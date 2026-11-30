from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from httpx import Response

from squidpdf.api.app import create_app
from squidpdf.core import Message, words
from squidpdf.terms.terms_file import TermsUnreadable
from tests.api.conftest import BASE_URL
from tests.helpers import assert_equal

_FIXTURE = Path(__file__).parents[2] / "fixtures" / "terms.md"
_SERVED = {
    "title": "Example terms",
    "last_changed": "Last changed 1 January 2000",
    "paragraphs": [
        {
            "lead": "First lead.",
            "pieces": [
                {
                    "kind": "words",
                    "text": "The first paragraph, which wraps onto a second line.",
                }
            ],
        },
        {
            "lead": "Second lead.",
            "pieces": [
                {"kind": "words", "text": "Write to "},
                {"kind": "email", "address": "someone@example.com"},
                {"kind": "words", "text": " about anything."},
            ],
        },
    ],
}


def _terms_answered(monkeypatch: pytest.MonkeyPatch, named: str | None) -> Response:
    if named is None:
        monkeypatch.delenv("SQUIDPDF_TERMS", raising=False)
    else:
        monkeypatch.setenv("SQUIDPDF_TERMS", named)
    # Its lifespan isn't run: the terms need no workers.
    return TestClient(create_app(), base_url=BASE_URL).get("/api/terms")


def test_the_terms_are_sent_as_the_deployment_wrote_them_and_none_where_it_names_none(
    monkeypatch, tmp_path
):
    assert_equal(_terms_answered(monkeypatch, None).json(), None, "no terms")
    path = tmp_path / "terms.md"
    written = _FIXTURE.read_text(encoding="utf-8")
    path.write_text(written, encoding="utf-8-sig", newline="\r\n")  # as Notepad saves it
    response = _terms_answered(monkeypatch, str(path))
    assert_equal(response.json(), _SERVED, "the terms, each paragraph's lines joined")

    path.write_text("# Terms #\n\n**A.** Given within\n30. days, or\n1.\n", encoding="utf-8")
    shown = _terms_answered(monkeypatch, str(path)).json()
    assert_equal(shown["title"], "Terms", "the title, its closing #s dropped")
    words_shown = [{"kind": "words", "text": "Given within 30. days, or 1."}]
    assert_equal(shown["paragraphs"][0]["pieces"], words_shown, "a number mid-paragraph")


# One case for each reason the page can't show a file, and the line it names.
_REFUSED = {
    "no title": ("Example terms\n\n**A.** x\n", "terms_no_title", 1),
    "a third line under the title": (
        "# T\nLast changed today\nby us\n\n**A.** x\n",
        "terms_title_too_long",
        3,
    ),
    "no paragraph": ("# T\n", "terms_no_paragraphs", 1),
    "a paragraph with no lead": ("# T\n\nNo lead.\n", "terms_no_lead", 3),
    "an empty lead": ("# T\n\n** ** x\n", "terms_empty_lead", 3),
    "a lead alone": ("# T\n\n**A.**\n", "terms_lead_alone", 3),
    "a lead said twice": ("# T\n\n**A.** x\n\n**A.** y\n", "terms_repeated_lead", 5),
    "bold past the lead": ("# T\n\n**A.** You must **not**.\n", "terms_emphasis", 3),
    "a list": ("# T\n\n**A.** You may not:\n- forge\n", "terms_list", 4),
    "a link": ("# T\n\n**A.** Write to [me](mailto:a@b.c).\n", "terms_link", 3),
    "HTML": ("# T\n\n**A.** <b>x</b>\n", "terms_html", 3),
    "a heading in a paragraph": ("# T\n\n**A.** x\n## More\n", "terms_heading", 4),
    "a bold title, as the draft's": (
        "# **T** · last changed [date]\n\n**A.** x\n",
        "terms_title_formatted",
        1,
    ),
    "a paragraph with no blank line above it": (
        "# T\n**A.** x\n",
        "terms_date_formatted",
        2,
    ),
    "the draft quoted as Markdown": ("> # T\n>\n> **A.** x\n", "terms_quote", 1),
    "a line of *": ("# T\n\n**A.** x\n* * *\n", "terms_rule", 4),
    "a backslash ending a line": ("# T\n\n**A.** first\\\nsecond\n", "terms_escape", 3),
    "an address in < >": ("# T\n\n**A.** Write to <a@b.co>.\n", "terms_email_brackets", 3),
    "an & code in the title": ("# Terms &amp; conditions\n\n**A.** x\n", "terms_entity", 1),
    "a table": ("# T\n\n**A.** x\n| a | b |\n", "terms_table", 4),
}


@pytest.mark.parametrize(("written", "key", "line"), _REFUSED.values(), ids=_REFUSED.keys())
def test_terms_the_page_cant_show_stop_the_app_starting(
    monkeypatch, tmp_path, written, key, line
):
    path = tmp_path / "terms.md"
    path.write_text(written, encoding="utf-8")
    monkeypatch.setenv("SQUIDPDF_TERMS", str(path))

    with pytest.raises(TermsUnreadable) as refused:
        create_app()

    repeated = {"lead": "A."} if key == "terms_repeated_lead" else {}
    facts = {"path": str(path), "line": line} | repeated
    expected = words.render(Message(key, facts))
    assert_equal(str(refused.value), expected, "why the terms are refused")


@pytest.mark.parametrize("unread", ["missing", "not UTF-8"])
def test_a_terms_file_that_cant_be_read_stops_the_app_starting(monkeypatch, tmp_path, unread):
    path = tmp_path / "terms.md"
    if unread == "not UTF-8":
        path.write_bytes("# T\n\n**Who.** \xe9t\xe9\n".encode("latin-1"))
    monkeypatch.setenv("SQUIDPDF_TERMS", str(path))

    with pytest.raises(TermsUnreadable) as refused:
        create_app()

    expected = {
        "missing": Message("terms_missing", {"path": str(path)}),
        "not UTF-8": Message("terms_not_utf8", {"path": str(path), "line": 3}),
    }[unread]
    assert_equal(str(refused.value), words.render(expected), "why the terms can't be read")
