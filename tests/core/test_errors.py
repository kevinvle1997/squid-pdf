from __future__ import annotations

from collections.abc import Iterator
from itertools import product

from squidpdf.api.errors.http import API_ERRORS
from squidpdf.core import (
    ErrorController,
    Failure,
    InvalidRequest,
    NotFound,
)
from tests.helpers import assert_equal


def test_the_error_controller_asks_its_rows_in_order_and_a_layer_above_adds_its_own():
    core_errors = ErrorController((Failure(KeyError, NotFound),))
    above = core_errors.with_rows(
        Failure(LookupError, InvalidRequest), Failure(KeyError, InvalidRequest)
    )
    said = [
        (core_errors.problem_of(KeyError("k")).type, "core's own row"),
        (above.problem_of(KeyError("k")).type, "core's row, asked before the ones added"),
        (above.problem_of(IndexError("i")).type, "a row added above"),
        (
            core_errors.problem_of(IndexError("i")).type,
            "core, unchanged by what was added above",
        ),
        (core_errors.problem_of(NotFound()).type, "a Problem, as it was raised"),
    ]
    expected = [
        ("not_found", "core's own row"),
        ("not_found", "core's row, asked before the ones added"),
        ("invalid_request", "a row added above"),
        ("server_error", "core, unchanged by what was added above"),
        ("not_found", "a Problem, as it was raised"),
    ]
    assert_equal(said, expected, "what each failure means")


def _types_in(raised: type[Exception] | tuple[type[Exception], ...]) -> tuple[type, ...]:
    if isinstance(raised, tuple):
        return raised
    return (raised,)


def _each_clash(rows: tuple[Failure, ...]) -> Iterator[str]:
    for below, later in enumerate(rows):
        for above, earlier in enumerate(rows[:below]):
            claims = product(_types_in(later.raised), _types_in(earlier.raised))
            for claimed, broader in claims:
                if issubclass(claimed, broader):
                    yield (
                        f"row {below} ({claimed.__name__}) "
                        f"sits below row {above} ({broader.__name__})"
                    )


def test_no_failure_row_sits_below_a_broader_one():
    shadowed = list(_each_clash(API_ERRORS.rows))
    assert_equal(shadowed, [], "rows no earlier row already claims")
