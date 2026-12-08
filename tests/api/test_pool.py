from __future__ import annotations

import asyncio
import contextlib
import gc
import logging
import multiprocessing
import os
import signal
import sys
import time
from collections.abc import AsyncIterator, Callable, Iterator
from functools import partial
from pathlib import Path

import pebble.pool.process
import pytest
from fastapi.testclient import TestClient

from squidpdf.api import constants as api_constants
from squidpdf.api.constants import WORKER_MEMORY_BYTES, WORKERS
from squidpdf.api.pool import WorkerPool, start_pool
from squidpdf.core import (
    LogController,
    LogEvent,
    Problem,
    start_request,
    tally_fields,
)
from squidpdf.documents.constants import ANALYSE_TIMEOUT_S
from squidpdf.editing.constants import EXPORT_TIMEOUT_S, FONT_LIST_TIMEOUT_S, RENDER_TIMEOUT_S
from tests.api.conftest import upload
from tests.conftest import LOG_LINE, log_lines
from tests.helpers import (
    assert_all,
    assert_at_least,
    assert_at_most,
    assert_equal,
    assert_false,
    assert_in,
    assert_not_in,
    assert_problem,
    assert_true,
)

_HANG_S = 60
_TIMEOUT_S = 0.5
_ENOUGH_S = 10
_BUSY_S = 5  # far past _TIMEOUT_S: a task that waited for these would be late
_WORK_S = 1
_POLL_S = 0.05


@pytest.fixture(scope="module")
def runner() -> Iterator[asyncio.Runner]:
    with asyncio.Runner() as runner:
        yield runner


@pytest.fixture(scope="module")
def pool(runner: asyncio.Runner) -> Iterator[WorkerPool]:
    pool = runner.run(_new_pool())
    yield pool
    runner.run(pool.close())


async def _new_pool() -> WorkerPool:
    return start_pool()


@contextlib.asynccontextmanager
async def _own_pool() -> AsyncIterator[WorkerPool]:
    pool = start_pool()
    try:
        yield pool
    finally:
        await pool.close()


def _hang() -> None:
    time.sleep(_HANG_S)


def _overeat() -> int:
    return len(bytearray(2 * WORKER_MEMORY_BYTES))


def _die() -> None:
    os._exit(1)


def _noop() -> None: ...


def test_a_worker_that_dies_says_the_file_is_damaged(runner, pool):
    with pytest.raises(Problem) as caught:
        runner.run(pool.run(_ENOUGH_S, _die))
    assert_equal(caught.value.type, "damaged", "problem for a task that couldn't finish")


def test_work_past_its_timeout_is_killed_and_called_too_slow(runner, pool):
    started = time.monotonic()
    with pytest.raises(Problem) as caught:
        runner.run(pool.run(_TIMEOUT_S, _hang))
    waited = time.monotonic() - started
    assert_equal(caught.value.type, "too_slow", "problem for a task that hung")
    assert_at_most(waited, _ENOUGH_S, f"seconds waited for a {_TIMEOUT_S} s timeout")


@pytest.mark.skipif(sys.platform != "linux", reason="the memory ceiling is Linux only")
def test_work_past_the_memory_ceiling_is_called_too_heavy(runner, pool):
    with pytest.raises(Problem) as caught:
        runner.run(pool.run(_ENOUGH_S, _overeat))
    assert_equal(caught.value.type, "too_heavy", "problem for a task past the memory ceiling")


def _wait_until(done: Callable[[], bool], seconds: float) -> bool:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if done():
            return True
        time.sleep(_POLL_S)
    return done()


def _is_gone(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return True
    return False


def _kill_idle_worker(client: TestClient, pool: WorkerPool) -> None:
    if client.portal is None:
        pytest.fail("the client hasn't started the app")
    measured = _wait_until(lambda: not pool.jobs, FONT_LIST_TIMEOUT_S)
    assert_true(measured, f"the font list was measured within {FONT_LIST_TIMEOUT_S} s")
    idle_pid = client.portal.call(pool.run, _ENOUGH_S, os.getpid)
    os.kill(idle_pid, signal.SIGKILL)
    gone = _wait_until(lambda: _is_gone(idle_pid), _ENOUGH_S)
    assert_true(gone, f"the killed worker was reaped within {_ENOUGH_S} s")


def _cannot_start(*_args: object) -> None:
    raise OSError("no room for another process")


def test_pdf_work_says_no_workers_while_none_can_start_and_works_on_once_they_can(
    own_app, monkeypatch, caplog, pdf_bytes
):
    with own_app.started() as client:
        doc = upload(client, pdf_bytes).json()
        page = f"/api/documents/{doc['id']}/pages/0"
        params = {"scale": 1, "build": doc["build"]}
        _kill_idle_worker(client, own_app.app.state.pool)
        after_a_kill = client.get(page, params=params)
        _kill_idle_worker(client, own_app.app.state.pool)
        with monkeypatch.context() as machine:
            machine.setattr(pebble.pool.process, "launch_process", _cannot_start)
            broken_pages = [client.get(page, params=params) for _ in range(2)]
            broken_health = client.get("/api/health")
        healed_page = client.get(page, params=params)
        healed_health = client.get("/api/health")

    assert_equal(after_a_kill.status_code, 200, "page image after an idle worker was killed")
    for broken_page in broken_pages:
        assert_problem(broken_page, "no_workers", 503)
    causes = [record for record in caplog.records if record.name == "squidpdf.api.pool"]
    assert_at_least(
        len(causes), len(broken_pages), "warnings the pool logged, one a page at least"
    )
    assert_all(
        causes, lambda record: "Traceback" in record.getMessage(), lambda record: record.msg
    )
    assert_problem(broken_health, "no_workers", 503)
    assert_equal(healed_page.status_code, 200, "page image once workers can start again")
    assert_equal(healed_health.json(), {"status": "ok"}, "health once workers can start again")


def test_a_task_sent_as_every_worker_dies_goes_again_on_a_new_pool():
    async def sent_as_every_worker_dies() -> tuple[set[int | None], int]:
        async with _own_pool() as pool:
            others = set(multiprocessing.active_children())
            await pool.run(_ENOUGH_S, _noop)
            workers = set(multiprocessing.active_children()) - others
            for worker in workers:
                worker.kill()
            return {worker.pid for worker in workers}, await pool.run(_ENOUGH_S, os.getpid)

    killed, worker_pid = asyncio.run(sent_as_every_worker_dies())

    assert_equal(len(killed), WORKERS, "workers killed")
    assert_not_in(worker_pid, killed, "the worker that ran the task")


class _TwoPartFailure(Exception):
    """Unpickling calls it with its message alone, so it can't be read back."""

    def __init__(self, first: str, second: str) -> None:
        super().__init__(f"{first} {second}")


def _raise_what_wont_rebuild() -> None:
    raise _TwoPartFailure("our", "bug")


def test_an_answer_that_cannot_make_the_trip_back_is_our_bug_and_the_pool_works_on():
    async def sent_then_more() -> tuple[BaseException, float]:
        async with _own_pool() as pool:
            with pytest.raises(Exception) as caught:
                await pool.run(_ENOUGH_S, _raise_what_wont_rebuild)
            began = time.monotonic()
            await pool.run(_ENOUGH_S, _noop)
            return caught.value, time.monotonic() - began

    failure, next_took = asyncio.run(sent_then_more())

    assert_false(isinstance(failure, Problem), f"a Problem for our own bug: {failure!r}")
    assert_in("can't make the trip back", str(failure), "what the server error says")
    assert_at_most(next_took, _BUSY_S, "seconds the next task took")


def test_time_spent_waiting_for_a_worker_counts_toward_the_timeout():
    async def queued_behind_busy_workers() -> tuple[Problem, float, dict[str, int]]:
        async with _own_pool() as pool:
            await pool.run(_ENOUGH_S, _noop)
            busy = [asyncio.ensure_future(pool.run(_BUSY_S, _hang)) for _ in range(WORKERS)]
            await asyncio.sleep(0)
            start_request()
            started = time.monotonic()
            with pytest.raises(Problem) as caught:
                await pool.run(_TIMEOUT_S, _noop)
            waited = time.monotonic() - started
            for task in busy:
                task.cancel()
            return caught.value, waited, tally_fields()

    problem, waited, tallied = asyncio.run(queued_behind_busy_workers())
    assert_equal(problem.type, "too_slow", "problem for a task that never got a worker")
    assert_at_most(waited, _BUSY_S / 2, "seconds waited, well short of the busy workers' time")
    assert_equal(list(tallied), ["queued_ms"], "what the request tallied")


def _log_a_line() -> None:
    # Named under the package, as every module is, so the server's handler writes it.
    LogController.for_module("squidpdf.tests.api.test_pool").write(
        LogEvent.GOOGLE_FETCH_LATE, timeout_s=2
    )


def test_a_line_logged_in_a_worker_has_the_servers_shape_and_its_requests_id(capfd):
    async def log_in_a_worker() -> str:
        request = start_request()
        async with _own_pool() as pool:
            await pool.run(_ENOUGH_S, _log_a_line)
        return request

    request = asyncio.run(log_in_a_worker())

    [line] = log_lines(capfd.readouterr().out)
    assert_true(LOG_LINE.fullmatch(line) is not None, f"{line!r} has the shape")
    expected = (
        f"WARN  skipped tests.api.test_pool google_fetch_late timeout_s=2 request={request}"
    )
    assert_in(expected, line, "the worker's line")


def _note_pid(folder: Path) -> None:
    """Renamed into place: the test waits for the file, and `write_text` empties it first."""
    written = folder / "pid.partial"
    written.write_text(str(os.getpid()))
    written.replace(folder / "pid")


def _note_pid_then_work(folder: Path) -> None:
    _note_pid(folder)
    time.sleep(_WORK_S)
    (folder / "done").touch()


def _leave_while_it_works(
    runner: asyncio.Runner, pool: WorkerPool, folder: Path, timeout: float
) -> tuple[int, bool]:
    async def leave() -> tuple[int, bool]:
        task = partial(_note_pid_then_work, folder)
        caller = asyncio.ensure_future(pool.run(timeout, task))
        while not (folder / "pid").exists():
            await asyncio.sleep(_POLL_S)
        caller.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await caller
        done_when_let_go = (folder / "done").exists()
        worker_pid = int((folder / "pid").read_text())

        def ended() -> bool:
            return (folder / "done").exists() or _is_gone(worker_pid)

        # Inside the loop: when it ends, anything still running is cancelled.
        await asyncio.to_thread(_wait_until, ended, _ENOUGH_S)
        return worker_pid, done_when_let_go

    return runner.run(leave())


def test_a_render_whose_browser_left_finishes_and_an_export_is_stopped(runner, pool, tmp_path):
    rendered, exported = tmp_path / "render", tmp_path / "export"
    rendered.mkdir()
    exported.mkdir()
    render_pid, done_when_let_go = _leave_while_it_works(
        runner, pool, rendered, RENDER_TIMEOUT_S
    )
    assert_true(done_when_let_go, "the render had finished its work as its caller was let go")
    assert_false(_is_gone(render_pid), "the render's worker is still alive")

    export_pid, _done = _leave_while_it_works(runner, pool, exported, EXPORT_TIMEOUT_S)

    assert_true(_is_gone(export_pid), "the export's worker was stopped")
    assert_false((exported / "done").exists(), "the export didn't run to its end")


def _note_pid_then_raise(folder: Path) -> None:
    _note_pid(folder)
    time.sleep(_WORK_S)
    raise ValueError("a bug in our own code")


def _answer_after(seconds: float, answer: int) -> int:
    time.sleep(seconds)
    return answer


def _die_once_noted(folder: Path) -> None:
    _wait_until((folder / "pid").exists, _ENOUGH_S)
    _die()


def test_tasks_run_at_once_answer_in_order_and_once_one_fails_the_rest_are_stopped(
    tmp_path, monkeypatch
):
    first_finishing_last = [partial(_answer_after, _WORK_S, 1), partial(_answer_after, 0, 2)]
    one_fails = [partial(_note_pid_then_work, tmp_path), partial(_die_once_noted, tmp_path)]

    async def each_run_at_once() -> tuple[list[int], Problem]:
        async with _own_pool() as pool:
            answers = await pool.run_at_once(ANALYSE_TIMEOUT_S, first_finishing_last)
            with pytest.raises(Problem) as failed:
                await pool.run_at_once(ANALYSE_TIMEOUT_S, one_fails)
            return answers, failed.value

    monkeypatch.setattr(api_constants, "WORKERS", 2)  # both at once, whatever the host's cores
    answers, failure = asyncio.run(each_run_at_once())

    assert_equal(answers, [1, 2], "answers, in the order sent")
    assert_equal(failure.type, "damaged", "what the dying task said")
    assert_false((tmp_path / "done").exists(), "the other ran to its end")


def _pool_log(caplog: pytest.LogCaptureFixture) -> list[str]:
    return [
        record.getMessage() for record in caplog.records if record.name == "squidpdf.api.pool"
    ]


def test_a_render_that_hits_a_bug_after_its_browser_left_is_logged_by_the_pool_alone(
    runner, pool, tmp_path, caplog
):
    caplog.set_level(logging.WARNING, logger="squidpdf.api.pool")

    async def leave() -> None:
        task = partial(_note_pid_then_raise, tmp_path)
        caller = asyncio.ensure_future(pool.run(RENDER_TIMEOUT_S, task))
        while not (tmp_path / "pid").exists():
            await asyncio.sleep(_POLL_S)
        caller.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await caller
        await asyncio.to_thread(_wait_until, lambda: bool(_pool_log(caplog)), _ENOUGH_S)

    runner.run(leave())

    errors = [
        record.getMessage() for record in caplog.records if record.levelno == logging.ERROR
    ]
    [said] = errors
    line, traceback_text = said.split("\n", 1)
    assert_equal(line, "failed  api.pool task_failed_caller_left", "the error the pool logged")
    assert_in("Traceback", traceback_text, "the bug's traceback, after its line")
    gc.collect()  # a task's unread error is logged when the task is collected
    asyncio_said = [
        record.getMessage() for record in caplog.records if record.name == "asyncio"
    ]
    assert_equal(asyncio_said, [], "errors asyncio logged: the pool said it")
