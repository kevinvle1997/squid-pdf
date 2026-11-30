from __future__ import annotations

from string import Formatter

import pytest

from squidpdf.core import Message, words
from squidpdf.documents.types import CountedSentence
from tests.conftest import pseudo_sentence
from tests.core.conftest import placeholders
from tests.helpers import assert_equal


def _sentences_unlike_english() -> list[tuple[str, str, str]]:
    english = words.CATALOGS[words.ENGLISH]
    unlike: list[tuple[str, str, str]] = []
    for language, catalog in words.CATALOGS.items():
        unlike += [(language, key, "missing") for key in english.keys() - catalog.keys()]
        unlike += [(language, key, "not in English") for key in catalog.keys() - english.keys()]
        both = catalog.keys() & english.keys()
        unlike += [
            (language, key, "other placeholders")
            for key in both
            if placeholders(catalog[key]) != placeholders(english[key])
        ]
        unlike += [
            (language, key, "other kind")
            for key in both
            if _is_counted(catalog[key]) != _is_counted(english[key])
        ]
    return sorted(unlike)


def _is_counted(entry: words.CatalogEntry) -> bool:
    return not isinstance(entry, str)


def test_every_language_has_every_sentence_with_the_same_placeholders_and_kind():
    assert_equal(_sentences_unlike_english(), [], "sentences a language says unlike English")


@pytest.mark.parametrize(
    ("key", "said", "how"),
    [
        ("too_long", None, "missing"),
        ("too_long", "{share}% TOO LONG", "other placeholders"),
    ],
    ids=["a sentence left out", "a placeholder renamed"],
)
def test_a_language_unlike_english_is_found(pseudo, monkeypatch, key, said, how):
    if said is None:
        monkeypatch.delitem(words.CATALOGS[pseudo], key)
    else:
        monkeypatch.setitem(words.CATALOGS[pseudo], key, said)
    assert_equal(_sentences_unlike_english(), [(pseudo, key, how)], "what the check finds")


def _counted_unlike_the_wire() -> list[tuple[str, str]]:
    return sorted(
        (language, key)
        for language, catalog in words.CATALOGS.items()
        for key, entry in catalog.items()
        if not isinstance(entry, str) and entry.keys() != CountedSentence.__required_keys__
    )


def test_every_sentence_with_a_count_has_the_forms_the_reply_sends_in_every_language():
    assert_equal(_counted_unlike_the_wire(), [], "sentences with a count, by language")


def test_every_placeholder_is_bare_so_the_browser_can_fill_it_too():
    for language, catalog in words.CATALOGS.items():
        dressed = [
            key for key, entry in catalog.items() if any(map(_dressed, _forms_of(entry)))
        ]
        assert_equal(dressed, [], f"{language!r} sentences the browser can't fill")


def _forms_of(entry: words.CatalogEntry) -> list[str]:
    return [entry] if isinstance(entry, str) else list(entry.values())


def _dressed(sentence: str) -> bool:
    return any(
        name and (spec or conv) for _text, name, spec, conv in Formatter().parse(sentence)
    )


@pytest.mark.parametrize(
    ("message", "said"),
    [
        (
            Message("as_is_detail", {"delta_pt": 3.14159}),
            "Runs 3.1 pt past where the original ended.",
        ),
        # Rounded up from a half, as the browser's Intl.NumberFormat writes it too.
        (
            Message("as_is_detail", {"delta_pt": 1.45}),
            "Runs 1.5 pt past where the original ended.",
        ),
        (
            Message("missing", {"chars": ["é", "ß"], "font": "Carlito Bold"}),
            "no é or ß in this font, so the line is drawn in our Carlito Bold",
        ),
    ],
    ids=["a fraction", "a half just under in binary", "characters"],
)
def test_a_message_is_said_in_english_with_its_facts_written_out(message, said):
    assert_equal(words.render(message), said, "the sentence")


def test_a_number_is_written_with_the_reader_s_decimal_separator(pseudo, monkeypatch):
    monkeypatch.setitem(words.CATALOGS[pseudo], "decimal_separator", ",")
    said = words.render(Message("as_is_detail", {"delta_pt": 3.14159}), pseudo)
    expected = pseudo_sentence("Runs 3,1 pt past where the original ended.")
    assert_equal(said, expected, "a fraction in another language")


@pytest.mark.parametrize(
    ("character", "said"),
    [
        ("\u2004", "three-per-em space"),
        ("\x01", "U+0001"),
    ],
    ids=["one only Unicode names", "one with no name at all"],
)
def test_a_character_that_draws_nothing_is_named(character, said):
    fit = Message("missing", {"chars": ["é", character], "font": "Noto Sans Regular"})
    expected = f"no é or {said} in this font, so the line is drawn in our Noto Sans Regular"
    assert_equal(words.render(fit), expected, "the sentence naming it")
    left_out = Message("left_out", {"letters": [character]})
    expected = f"Left out {said}, which no font we have can draw."
    assert_equal(words.render(left_out), expected, "the sentence naming it")


def test_a_character_is_quoted_or_named_so_it_reads_as_the_one_it_is():
    fit = Message(
        "missing", {"chars": ["(", "Z", "€", "I", "l", "0", "1"], "font": "Noto Sans Regular"}
    )
    expected = (
        "no “(” or Z or “€” or capital I or lowercase l or zero or 1 in this font,"
        " so the line is drawn in our Noto Sans Regular"
    )
    assert_equal(words.render(fit), expected, "symbols quoted, look-alikes named, a 1 as is")


def _left_out(character: str) -> Message:
    return Message("left_out", {"letters": [character]})


def test_every_character_name_in_the_catalog_is_said_for_its_character(pseudo):
    names = {
        key: said
        for key, said in words.CATALOGS[words.ENGLISH].items()
        if key.startswith("char_")
    }
    unsaid = [
        key
        for key, said in names.items()
        if words.render(_left_out(chr(int(key.removeprefix("char_u"), 16))), pseudo)
        != pseudo_sentence(f"Left out {said}, which no font we have can draw.")
    ]
    assert_equal(unsaid, [], "names in the catalog their character isn't said by")
