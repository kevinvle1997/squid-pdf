from __future__ import annotations

import pytest

from squidpdf.core import words
from tests.api.conftest import NOT_A_PDF, around
from tests.conftest import PSEUDO, pseudo_sentence
from tests.helpers import assert_equal, assert_in, assert_problem


def _in(language: str) -> dict[str, str]:
    return {"accept-language": language}


@pytest.mark.parametrize(
    ("accept_language", "chosen"),
    [
        (None, "en"),
        (f"fr, {PSEUDO}-XX;q=0.9, en;q=0.8", PSEUDO),
        (f"{PSEUDO}-XX;q=0.9, {PSEUDO};q=0", "en"),
    ],
    ids=[
        "no header",
        "the best we have, by weight, more exactly",
        "one refused, though a longer form of it is wanted",
    ],
)
def test_the_language_answered_in_is_the_most_wanted_one_we_have(
    pseudo, mine, doc, accept_language, chosen
):
    headers = {} if accept_language is None else _in(accept_language)
    response = mine.get(f"/api/documents/{doc['id']}", headers=headers)
    assert_equal(
        response.headers["content-language"], chosen, f"the language for {accept_language!r}"
    )


def test_a_document_s_sentences_come_in_the_language_asked_for(pseudo, mine, doc, monkeypatch):
    # English's joiner has no letters to shout, so the test language is given its own.
    monkeypatch.setitem(words.CATALOGS[pseudo], "join_parts", " / ")
    response = mine.get(f"/api/documents/{doc['id']}", headers=_in(PSEUDO))
    assert_equal(response.headers["content-language"], PSEUDO, "the language it's in")
    assert_in("Accept-Language", response.headers["vary"], "what the answer varies by")
    sentences = response.json()["sentences"]
    for key in ("missing", "empty", "page_left_out", "how_to_fix", "new_text", "back_to"):
        in_pseudo = pseudo_sentence(words.sentence(key))
        assert_equal(sentences[key], in_pseudo, f"a sentence the browser fills, {key}")
    changed = sentences["changed_places"]
    each_form = {
        form: pseudo_sentence(each) for form, each in words.forms("changed_places").items()
    }
    assert_equal(changed, each_form, "a sentence with a count, in each form")
    assert_equal(sentences["join_parts"], " / ", "what joins sentences said at once")
    shrink = sentences["options"]["shrink"]["label"]
    assert_equal(shrink, pseudo_sentence(words.sentence("shrink_label")), "a way out's name")
    turned = sentences["approximate"]["turned_text"]
    assert_equal(turned, pseudo_sentence(words.sentence("turned_text")), "why text won't match")
    hyphen = sentences["characters"]["\u00ad"]
    assert_equal(
        hyphen, pseudo_sentence(words.sentence("char_u00ad")), "a letter that draws nothing"
    )
    times = next(font for font in response.json()["fonts"] if font["name"] == "Times-Roman")
    said = (times["why"], times["why_code"], times["why_params"])
    expected: tuple[str, str, dict] = (
        pseudo_sentence(words.sentence("font_not_in_file")),
        "font_not_in_file",
        {},
    )
    assert_equal(said, expected, "why Times stands in")


def test_one_language_s_etag_never_answers_for_another(pseudo, mine, doc):
    url = f"/api/documents/{doc['id']}"
    english = mine.get(url)
    assert_equal(english.headers["cache-control"], "private, no-cache", "document caching")
    asked_again = {"if-none-match": english.headers["etag"]}
    same = mine.get(url, headers=asked_again)
    assert_equal(same.status_code, 304, "the same language, unchanged")
    assert_in("Accept-Language", same.headers["vary"], "what the 304 varies by")
    other = mine.get(url, headers={**asked_again, **_in(PSEUDO)})
    assert_equal(other.status_code, 200, "another language, with English's ETag")
    missing = other.json()["sentences"]["missing"]
    assert_equal(
        missing, pseudo_sentence(words.sentence("missing")), "the body it answered with"
    )


def test_a_problem_is_said_in_the_language_asked_for_with_its_code(pseudo, mine):
    response = mine.post(
        "/api/documents",
        content=NOT_A_PDF,
        headers={"content-type": "application/pdf", **_in(PSEUDO)},
    )
    assert_problem(response, "not_a_pdf", 415)
    body = response.json()
    expected: tuple[str, str, dict] = (
        pseudo_sentence(words.sentence("not_a_pdf")),
        "not_a_pdf",
        {},
    )
    assert_equal((body["detail"], body["code"], body["params"]), expected, "what it says")
    assert_equal(response.headers["content-language"], PSEUDO, "the language it's in")
    assert_in("Accept-Language", response.headers["vary"], "what the answer varies by")


def test_render_says_what_went_wrong_in_the_language_asked_for(pseudo, mine, doc):
    span = next(s for s in doc["spans"] if s["text"].startswith("Made"))
    edits = [
        {"kind": "replace", "span_id": "nosuchspan00", "text": "x"},
        {"kind": "replace", "span_id": span["id"], "text": span["text"] + "!!"},
    ]
    body = {"edits": edits, "scale": 2, "regions": [around(span)]}
    response = mine.post(f"/api/documents/{doc['id']}/render", json=body, headers=_in(PSEUDO))
    assert_equal(response.headers["content-language"], PSEUDO, "the language it's in")
    assert_in("Accept-Language", response.headers["vary"], "what the answer varies by")
    rendered = response.json()

    [skipped] = rendered["skipped"]
    expected: tuple[str, str, dict] = (
        pseudo_sentence(words.sentence("no_span")),
        "no_span",
        {},
    )
    assert_equal((skipped["detail"], skipped["code"], skipped["params"]), expected, "the skip")
    fit = rendered["fits"][span["id"]]
    [part] = fit["message_parts"]
    percent = part["params"]["percent"]
    too_long = pseudo_sentence(words.sentence("too_long")).format(percent=percent)
    assert_equal(fit["message"], too_long, "the fit's message")
    parts = [{"code": "too_long", "params": {"percent": percent}}]
    assert_equal(fit["message_parts"], parts, "the fit's message, unsaid")
