from __future__ import annotations

import hashlib
import os
import time
from pathlib import Path
from typing import get_args

import pymupdf

from squidpdf.core import Fidelity
from squidpdf.documents.constants import IDLE_S
from squidpdf.editing.export import _TALLY_OF  # noqa: PLC2701 (every fidelity has a tally)
from tests.api.conftest import (
    NOT_A_PDF,
    InProcess,
    edit_counts,
    export_lines,
    log_fields,
    span_starting,
    upload,
)
from tests.conftest import LOG_LINE, log_lines, named_with_widths
from tests.helpers import (
    assert_all,
    assert_equal,
    assert_in,
    assert_not_in,
    assert_problem,
    assert_true,
)

_HEADER = "Squid-Request-Id"
_UNLISTED = "WescottHouseSans"


def test_a_request_logs_one_line_by_its_route_naming_the_id_its_reply_carries(
    browser, pdf_bytes, capsys
):
    mine = browser()
    capsys.readouterr()
    doc = upload(mine, pdf_bytes).json()
    [uploaded] = log_lines(capsys.readouterr().out)
    fields = log_fields(uploaded)
    assert_in("queued_ms", fields, "the wait for a worker, on the upload's line")
    assert_in("worker_ms", fields, "the work in it, on the upload's line")

    answer = mine.get(f"/api/documents/{doc['id']}")

    [line] = log_lines(capsys.readouterr().out)
    request = answer.headers[_HEADER]
    assert_equal(LOG_LINE.fullmatch(line) is not None, True, f"{line!r} has the shape")
    expected = "noted   api.access request_done method=GET route=/api/documents/{doc_id}"
    assert_in(f" INFO  {expected} status=200 ms=", line, "the request's line")
    assert_equal(line.split()[-1], f"request={request}", "the id its reply carries")
    mine.get("/api/health")
    assert_equal(log_lines(capsys.readouterr().out), [], "lines for the health check")


def _substitute_lines(lines: list[str]) -> list[dict[str, str]]:
    return [log_fields(line) for line in lines if " edit_in_substitute " in line]


def _replaced(span: dict, text: str) -> dict:
    return {"kind": "replace", "span_id": span["id"], "text": text}


def test_an_export_with_a_redaction_gives_mupdf_nothing_to_say(
    app, browser, pdf_bytes, monkeypatch
):
    # In the test's own process: what MuPDF says, it writes to its process's output, the log.
    monkeypatch.setattr(app.state, "pool", InProcess())
    mine = browser()
    doc = upload(mine, pdf_bytes).json()
    made = span_starting(doc, 0, "Made")
    # Reading flushes first: earlier work's "... repeated N times..." would land in this export.
    pymupdf.TOOLS.mupdf_warnings()

    body = {"edits": [{"kind": "redact", "span_id": made["id"]}]}
    response = mine.post(f"/api/documents/{doc['id']}/export", json=body)

    assert_equal(response.status_code, 200, "the export's status")
    assert_equal(pymupdf.TOOLS.mupdf_warnings(), "", "what MuPDF said on the way")


def test_an_export_counts_its_edits_by_whether_they_kept_their_font_and_names_each_substitute(
    app, browser, pdf_bytes, capsys, monkeypatch
):
    monkeypatch.setattr(app.state, "pool", InProcess())
    mine = browser()
    doc = upload(mine, pdf_bytes).json()
    delivery, made = span_starting(doc, 1, "Delivery"), span_starting(doc, 0, "Made")
    invoices = span_starting(doc, 1, "Invoices")
    edits = [
        *(_replaced(span, span["text"].replace("14", "2")) for span in (delivery, made)),
        _replaced(invoices, invoices["text"]),
    ]

    lines = export_lines(mine, doc, edits, capsys)

    expected = {"edits_exact": "1", "edits_substitute": "1"}
    assert_equal(edit_counts(lines), expected, "the export's counts")
    [substitute_line] = [line for line in lines if " edit_in_substitute " in line]
    assert_true(LOG_LINE.fullmatch(substitute_line) is not None, f"{substitute_line!r}'s shape")
    [request] = {line.split()[-1] for line in lines}
    fields = log_fields(substitute_line)
    named = {name: fields[name] for name in ("font", "face", "same_widths", "width_delta_pct")}
    # Liberation Serif has Times's widths: nothing on the line moves, whatever was typed.
    widths = {"same_widths": "true", "width_delta_pct": "0.0"}
    expected_fields = {"font": "times", "face": "LiberationSerif-Regular.ttf", **widths}
    assert_equal(named, expected_fields, "the font, the face that drew it, and its widths")
    assert_equal(f"request={fields['request']}", request, "the export's request")


def test_every_fidelity_has_a_tally_on_the_exports_line():
    assert_equal(sorted(_TALLY_OF), sorted(get_args(Fidelity)), "the fidelities export counts")


def test_a_document_says_once_as_its_work_ends_how_many_edits_it_had_and_if_it_was_exported(
    app, browser, pdf_bytes, capsys, monkeypatch
):
    monkeypatch.setattr(app.state, "pool", InProcess())
    mine = browser()
    exported, edited, opened = (upload(mine, pdf_bytes).json() for _ in range(3))
    delivery, made = span_starting(exported, 1, "Delivery"), span_starting(exported, 0, "Made")
    edits = [_replaced(span, span["text"].replace("14", "2")) for span in (delivery, made)]
    # Two edits, one undone, then the export: an undo takes no edit back from the count.
    for sent in (edits[:1], edits, edits[:1]):
        _render(mine, exported, sent)
    exported_file = mine.post(f"/api/documents/{exported['id']}/export", json={"edits": edits})
    _render(mine, edited, edits[:1])
    unedited_file = mine.post(f"/api/documents/{opened['id']}/export", json={"edits": []})
    downloads = (exported_file.status_code, unedited_file.status_code)
    assert_equal(downloads, (200, 200), "the downloads")
    assert_problem(upload(mine, NOT_A_PDF), "not_a_pdf", 415)
    capsys.readouterr()

    mine.delete(f"/api/documents/{exported['id']}")
    for doc in (edited, opened):
        _idle(app, doc)
    app.state.documents.sweep()

    lines = [line for line in log_lines(capsys.readouterr().out) if " document_ended " in line]
    assert_all(lines, lambda line: LOG_LINE.fullmatch(line) is not None, repr)
    ended = sorted((log_fields(line)["edits"], log_fields(line)["exported"]) for line in lines)
    expected = [("0", "false"), ("1", "false"), ("2", "true")]
    assert_equal(ended, expected, "each opened document's edits and download, once")


def _render(mine, doc: dict, edits: list[dict]) -> None:
    body = {"edits": edits, "scale": 2, "regions": []}
    rendered = mine.post(f"/api/documents/{doc['id']}/render", json=body)
    assert_equal(rendered.status_code, 200, "rendered")


def _idle(app, doc: dict) -> None:
    folder, _owner = app.state.documents.find(doc["id"])
    past = time.time() - IDLE_S - 1
    os.utime(folder, (past, past))


def test_a_bug_logs_its_traceback_once_as_an_error_with_the_id_its_reply_carries(
    browser, capsys
):
    crashed = browser().get("/api/crash")
    assert_problem(crashed, "server_error", 500)
    assert_not_in("a bug nobody caught", crashed.text, "the body of a crash")

    output = capsys.readouterr().out
    request = crashed.headers[_HEADER]
    lines = log_lines(output)
    assert_all(lines, lambda line: line.endswith(f"request={request}"), repr)
    said = [" ".join(line.split()[1:5]) for line in lines]
    expected = [
        "ERROR noted api.access request_done",
        "ERROR failed api.errors.http unhandled",
    ]
    assert_equal(sorted(said), sorted(expected), "the request's lines")
    assert_equal(output.count("RuntimeError: a bug nobody caught"), 1, "tracebacks logged")


def test_nothing_logged_carries_a_document_its_words_its_fonts_or_its_owner(
    app, browser, pdf_bytes, capsys, monkeypatch, tmp_path
):
    monkeypatch.setattr(app.state, "pool", InProcess())
    mine = browser()
    capsys.readouterr()
    doc = upload(mine, pdf_bytes).json()
    delivery, made = span_starting(doc, 1, "Delivery"), span_starting(doc, 0, "Made")
    edits = [_replaced(span, span["text"].replace("14", "2")) for span in (delivery, made)]
    rendered = mine.post(
        f"/api/documents/{doc['id']}/render", json={"edits": edits, "scale": 2, "regions": []}
    )
    exported = mine.post(f"/api/documents/{doc['id']}/export", json={"edits": edits})
    assert_equal((rendered.status_code, exported.status_code), (200, 200), "edited, exported")
    path = named_with_widths(
        str(tmp_path / "named.pdf"), "Carlito Regular", base_font=_UNLISTED
    )
    named = upload(mine, Path(path).read_bytes()).json()
    [hello] = named["spans"]
    unlisted_edit = _replaced(hello, "Hello here")
    exported = mine.post(
        f"/api/documents/{named['id']}/export", json={"edits": [unlisted_edit]}
    )
    assert_equal(exported.status_code, 200, "the unlisted font's document, exported")
    for each in (doc, named):
        mine.delete(f"/api/documents/{each['id']}")

    output = capsys.readouterr().out
    owner = mine.cookies["__Host-owner"]
    private = {
        "the document's id": doc["id"],
        "the owner token": owner,
        "the owner token's hash": hashlib.sha256(owner.encode()).hexdigest(),
        **{f"edit {position}'s text": edit["text"] for position, edit in enumerate(edits)},
        **{f"span {span['id']}'s text": span["text"] for span in doc["spans"]},
        **{f"font {font['name']}": font["name"] for font in doc["fonts"]},
        **{f"font {font['name']}'s shown name": font["shown_name"] for font in doc["fonts"]},
        "the file's own name for its font": _UNLISTED,
        "the unlisted line's words, before": hello["text"],
        "the unlisted line's words, after": unlisted_edit["text"],
    }
    lines = log_lines(output)
    accessed = [line for line in lines if " request_done " in line]
    assert_equal(len(accessed), 7, "an access line per request")
    ended = [line for line in lines if " document_ended " in line]
    assert_equal(len(ended), 2, "a line as each document's work ends")
    [substitute, unlisted] = _substitute_lines(lines)
    assert_equal(substitute["font"], "times", "a font one of our lists names")
    named_fields = (unlisted["font"], unlisted["face"], unlisted["same_widths"])
    expected = ("unlisted", "LiberationSans-Regular.ttf", "false")
    assert_equal(named_fields, expected, "the font no list of ours names, and its kind's face")
    for what, value in private.items():
        assert_not_in(value, output, what)
