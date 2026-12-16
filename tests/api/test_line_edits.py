from __future__ import annotations

from pathlib import Path

import pymupdf
import pytest

from tests.api.conftest import around, drawn_page, render, span_starting, upload
from tests.conftest import (
    SENTENCE,
    drawn_with,
    each_letter,
    each_span,
    type3_pieces_at,
    write_runs,
)
from tests.helpers import (
    assert_at_most,
    assert_close,
    assert_equal,
    assert_in,
    assert_problem,
    assert_true,
)

_SIZE = 10
_LEFT = 72
_SENTENCE_AT = (_LEFT, 100)
_BILL = (("Please pay the full ", "helv"), ("total", "hebo"), (" today.", "helv"))
_BILL_AT = (_LEFT, 160)
_DATED = (("Jan", "helv"), (" ", "hebo"), ("2022", "helv"))
_RULE_GAP = 6
_FAR = (480, 400)
_MOVED = 0.05  # a run further than this from where it was has moved: MOVED_PT


def _lines_page() -> bytes:
    doc = pymupdf.open()
    page = doc.new_page()
    write_runs(page, SENTENCE, origin=_SENTENCE_AT, size=_SIZE)
    bill_end = write_runs(page, _BILL, origin=_BILL_AT, size=_SIZE)[-1]
    rule_x = bill_end + _RULE_GAP
    page.draw_line((rule_x, _BILL_AT[1] - _SIZE), (rule_x, _BILL_AT[1] + 2), width=0.5)
    page.insert_text(_FAR, "far", fontsize=_SIZE)
    return doc.tobytes()


@pytest.fixture
def lines_doc(mine) -> dict:
    return upload(mine, _lines_page()).json()


def _line_of(doc: dict, text: str) -> list[dict]:
    by_id = {span["id"]: span for span in doc["spans"]}
    line = next(
        line
        for line in doc["lines"]
        if any(by_id[span_id]["text"].startswith(text) for span_id in line["span_ids"])
    )
    return [by_id[span_id] for span_id in line["span_ids"]]


def _typed(spans: list[dict], texts: list[str], strategy: str = "as-is") -> dict:
    runs = [
        {"span_id": span["id"], "text": text} for span, text in zip(spans, texts, strict=True)
    ]
    return {"kind": "replace_runs", "runs": runs, "strategy": strategy}


def _exported(client, doc: dict, edits: list[dict]) -> list[dict]:
    response = client.post(f"/api/documents/{doc['id']}/export", json={"edits": edits})
    assert_equal(response.status_code, 200, "exported")
    page = pymupdf.open(stream=response.content, filetype="pdf")[0]
    return list(each_span(page.get_text("dict")["blocks"]))


def _drawn(spans: list[dict], text: str) -> dict:
    return next(span for span in spans if span["text"].strip() == text.strip())


def test_a_line_edited_as_one_keeps_each_runs_font_and_moves_the_runs_after_the_change(
    mine, lines_doc
):
    spans = _line_of(lines_doc, "Text")
    edit = _typed(spans, ["Text is now grouped into ", "spans", " (one style)."])
    fits = render(mine, lines_doc, [edit], [around(spans[0])]).json()["fits"]

    saved = _exported(mine, lines_doc, [edit])

    delta = fits[spans[0]["id"]]["delta_pt"]
    unchanged = _drawn(saved, "Text is now grouped into")["origin"][0]
    assert_close(unchanged, spans[0]["origin"][0], 0.01, "the run the change starts in")
    for span in spans[1:]:
        drawn = _drawn(saved, span["text"])
        moved_by = drawn["origin"][0] - span["origin"][0]
        assert_close(moved_by, delta, _MOVED, f"how far {span['text']!r} moved")
    assert_in("Bold", _drawn(saved, "spans")["font"], "the bold word's font, still bold")
    plain = [
        _drawn(saved, text)["font"] for text in ("Text is now grouped into", "(one style).")
    ]
    assert_equal(["Bold" in font for font in plain], [False, False], "the rest, still plain")


def _spaced_page() -> bytes:
    """Its space is a run in a font of its own, as a browser's print to PDF draws one."""
    doc = pymupdf.open()
    write_runs(doc.new_page(), _DATED, origin=_SENTENCE_AT, size=_SIZE)
    return doc.tobytes()


def test_a_line_whose_space_is_a_run_of_its_own_is_edited(mine):
    doc = upload(mine, _spaced_page()).json()
    spans = _line_of(doc, "Jan")
    # Longer, so the runs after it move: the space is erased to be drawn again.
    edit = _typed(spans, ["June", " ", "2022"])

    notices = render(mine, doc, [edit], [around(spans[0])]).json()["notices"]
    saved = _exported(mine, doc, [edit])

    assert_equal(notices, [], "what's said of the line")
    words = [span["text"].strip() for span in saved if span["text"].strip()]
    assert_equal(words, ["June", "2022"], "the words the saved page draws")


def test_a_line_typed_past_its_room_says_so_and_shrunk_leaves_the_runs_after_it_in_place(
    mine, lines_doc
):
    spans = _line_of(lines_doc, "Please")
    edit = _typed(spans, ["Please pay the fuller ", "total", " today."])

    fits = render(mine, lines_doc, [edit], [around(spans[0])]).json()["fits"]
    saved = _exported(mine, lines_doc, [{**edit, "strategy": "shrink"}])

    assert_equal(sorted(fits), sorted(span["id"] for span in spans), "a fit per run redrawn")
    first = fits[spans[0]["id"]]
    assert_equal(first["options"], ["shrink", "as-is"], "the ways out")
    assert_in("too long", first["message"], "what's said of it")
    shared = {fit["delta_pt"] for fit in fits.values()}
    assert_equal(shared, {first["delta_pt"]}, "one length, the line's, on every run")
    changed = _drawn(saved, "Please pay the fuller")
    assert_true(changed["size"] < _SIZE, f"the changed run drawn smaller: {changed['size']}")
    for span in spans[1:]:
        drawn = _drawn(saved, span["text"])
        assert_close(
            drawn["origin"][0], span["origin"][0], _MOVED, f"where {span['text']!r} is"
        )
    assert_in("Bold", _drawn(saved, "total")["font"], "the bold word, still bold")


def test_a_redaction_of_one_run_after_its_lines_edit_takes_the_whole_edit(mine, lines_doc):
    spans = _line_of(lines_doc, "Text")
    edit = _typed(spans, ["Text is now grouped into ", "spans", " (one style)."])
    redact = {"kind": "redact", "span_id": spans[1]["id"]}

    saved = _exported(mine, lines_doc, [edit, redact])

    texts = [span["text"].strip() for span in saved]
    assert_in("Text is grouped into", texts, "the line as it was, but for the redaction")
    assert_equal("spans" in texts, False, "the word redacted")


def test_a_line_edit_over_a_run_redacted_before_it_is_refused(mine, lines_doc):
    spans = _line_of(lines_doc, "Text")
    redact = {"kind": "redact", "span_id": spans[1]["id"]}
    edit = _typed(spans, ["Text is now grouped into ", "spans", " (one style)."])

    response = render(mine, lines_doc, [redact, edit], [around(spans[0])])

    assert_problem(response, "redaction_conflict", 422)


def _saved_letters(client, doc: dict, edits: list[dict]) -> list[dict]:
    """Each letter the saved file draws on its page, with where, in reading order."""
    response = client.post(f"/api/documents/{doc['id']}/export", json={"edits": edits})
    assert_equal(response.status_code, 200, "exported")
    page = pymupdf.open(stream=response.content, filetype="pdf")[0]
    return list(each_letter(page.get_text("rawdict")["blocks"]))


def _letter_x(letters: list[dict], words: str, *, baseline: float) -> float:
    """Where `words` starts on the line at `baseline`, as the saved file draws it."""
    line = sorted(
        (letter for letter in letters if abs(letter["origin"][1] - baseline) < 1),
        key=lambda letter: letter["origin"][0],
    )
    at = "".join(letter["c"] for letter in line).index(words)
    return line[at]["origin"][0]


def _page_x(span: dict, before: str) -> float:
    """Where the page draws what follows `before` in `span`, set in plain Helvetica."""
    return span["origin"][0] + pymupdf.get_text_length(before, "helv", _SIZE)


def _part(span: dict, text: str, **cut: int) -> dict:
    """An edit of part of one span, from `start` to `end`, typed as `text`."""
    return {"kind": "replace_runs", "runs": [{"span_id": span["id"], "text": text, **cut}]}


def test_a_split_lets_an_edit_grow_only_into_the_gap_before_what_follows(mine, lines_doc):
    """A line's end may run a little past its room; text right after a split may not."""
    first = _line_of(lines_doc, "Text")[0]
    edit = _part(first, "Text is i ", end=len("Text is "))

    fits = render(mine, lines_doc, [edit], [around(first)]).json()["fits"]

    fit = fits[first["id"]]
    assert_at_most(fit["delta_pt"], 5, "within the tolerance a line's end has")
    assert_in("too long", fit["message"], "but past the gap, so said")


def test_edits_on_both_sides_of_a_split_both_stand_where_the_page_drew_them(mine, lines_doc):
    first = _line_of(lines_doc, "Text")[0]
    split = len("Text is ")
    before = _part(first, "Test is ", end=split)
    after = {**_part(first, "gathered into ", start=split)}

    rendered = render(mine, lines_doc, [before, after], [around(first)]).json()
    letters = _saved_letters(mine, lines_doc, [before, after])

    assert_in(f"{first['id']}@{split}", rendered["fits"], "a fit kept by where it starts")

    baseline = first["origin"][1]
    assert_close(_letter_x(letters, "Test", baseline=baseline), first["origin"][0], 0.05, "one")
    assert_close(
        _letter_x(letters, "gathered", baseline=baseline),
        _page_x(first, "Text is "),
        _MOVED,
        "the other, from the split",
    )


def test_words_set_apart_after_a_split_stay_where_the_page_drew_them(mine):
    sent = drawn_page("BT /F 12 Tf 6 Tw 72 700 Td (Line to edit) Tj ET")
    doc = upload(mine, sent).json()
    line = span_starting(doc, 0, "Line")

    letters = _saved_letters(mine, doc, [_part(line, "Lime", end=len("Line"))])

    page = pymupdf.open(stream=sent, filetype="pdf")[0]
    drawn = list(each_letter(page.get_text("rawdict")["blocks"]))
    baseline = line["origin"][1]
    for word in ("to", "edit"):
        was = _letter_x(drawn, word, baseline=baseline)
        now = _letter_x(letters, word, baseline=baseline)
        assert_close(now, was, _MOVED, f"where {word!r} is")


def test_an_edit_before_a_split_in_text_a_redraw_wont_match_is_still_approximate(
    mine, tmp_path
):
    # Under the least letter spacing a redraw copies, so the part a split keeps closes up.
    long_line = "Terms of payment are thirty days net of any deductions"
    path = drawn_with(str(tmp_path / "spaced.pdf"), setting="0.15 Tc", text=long_line)
    doc = upload(mine, Path(path).read_bytes()).json()
    line = span_starting(doc, 0, "Terms")
    edit = _part(line, "Term", end=len("Terms"))

    fit = render(mine, doc, [edit], [around(line)]).json()["fits"][line["id"]]

    assert_equal(line["why"]["code"], "spaced_text", "why the line is approximate")
    why = fit["why"]
    judged = (fit["fidelity"], None if why is None else why["code"])
    assert_equal(judged, ("approximate", "spaced_text"), "the edit, as render says it")


@pytest.mark.parametrize(
    "cut",
    [{"end": 500}, {"start": 4, "end": 4}],
    ids=["past the text", "nothing"],
)
def test_a_split_where_a_span_has_no_text_is_a_bad_request(mine, lines_doc, cut):
    first = _line_of(lines_doc, "Text")[0]

    response = render(mine, lines_doc, [_part(first, "x", **cut)], [around(first)])

    assert_problem(response, "invalid_request", 400)


_RAISED = (
    ("Our office moved on the 1", 11, 0),
    ("st", 6, 4),
    (" and now covers 120 m", 11, 0),
    ("2", 6, 4),
    (" of floor space.", 11, 0),
)
_RAISED_AT = (_LEFT, 300)


def _raised_page() -> bytes:
    """Small letters raised in the middle of a line, as a word processor sets them."""
    doc = pymupdf.open()
    page = doc.new_page()
    x, baseline = float(_RAISED_AT[0]), _RAISED_AT[1]
    for text, size, rise in _RAISED:
        page.insert_text((x, baseline - rise), text, fontsize=size, fontname="helv")
        x += pymupdf.get_text_length(text, fontname="helv", fontsize=size)
    return doc.tobytes()


def test_a_line_with_a_raised_letter_inside_it_is_edited_a_side_at_a_time_in_place(mine):
    doc = upload(mine, _raised_page()).json()
    by_id = {span["id"]: span for span in doc["spans"]}
    joined = [[by_id[span_id]["text"] for span_id in line["span_ids"]] for line in doc["lines"]]
    assert_equal(joined, [], "a line that would close the room the raised letters hold")
    before = span_starting(doc, 0, " and now covers")
    after = span_starting(doc, 0, " of floor space")
    edit = {"kind": "replace", "span_id": before["id"], "text": " and now covers 130 m"}

    rendered = render(mine, doc, [edit], [around(before)]).json()
    saved = _saved_letters(mine, doc, [edit])

    assert_equal(rendered["notices"], [], "what's said of the edit")
    x = _letter_x(saved, "of floor", baseline=_RAISED_AT[1])
    assert_close(
        x, after["origin"][0] + pymupdf.get_text_length(" ", "helv", 11), 0.05, "where"
    )


def test_a_word_of_the_line_below_starting_where_two_runs_meet_leaves_them_one_line(mine):
    doc = pymupdf.open()
    page = doc.new_page()
    met = write_runs(page, _BILL, origin=_BILL_AT, size=_SIZE)[1]
    below = (met - 0.5, _BILL_AT[1] + _SIZE)
    page.insert_text(below, "i", fontsize=_SIZE, fontname="helv")

    joined = _line_of(upload(mine, doc.tobytes()).json(), "Please")

    assert_equal([span["text"] for span in joined], [text for text, _ in _BILL], "the line")


_MARKED = "The contract is underlined for emphasis here and marked text here today."
_MARKED_AT = (_LEFT, 220)
# A rule goes under the first, a marker behind the second.
_MARKED_WORDS = ("underlined for emphasis here", "marked text here")


def _marked_page() -> bytes:
    """One style throughout, so the file draws it in one run, with a drawing on part of it."""
    doc = pymupdf.open()
    page = doc.new_page()
    x, baseline = float(_MARKED_AT[0]), float(_MARKED_AT[1])
    page.insert_text((x, baseline), _MARKED, fontsize=_SIZE, fontname="helv")

    def edges_of(words: str) -> tuple[float, float]:
        start = _MARKED.index(words)
        before, through = _MARKED[:start], _MARKED[: start + len(words)]
        return (
            x + pymupdf.get_text_length(before, "helv", _SIZE),
            x + pymupdf.get_text_length(through, "helv", _SIZE),
        )

    underlined, marked = (edges_of(words) for words in _MARKED_WORDS)
    page.draw_line((underlined[0], baseline + 2), (underlined[1], baseline + 2), width=0.5)
    marker = pymupdf.Rect(marked[0], baseline - _SIZE, marked[1], baseline + 2)
    page.draw_rect(marker, color=None, fill=(1, 1, 0))
    return doc.tobytes()


@pytest.mark.parametrize(
    ("word", "typed", "stays"),
    [
        ("contract", "deal", "underlined"),
        ("emphasis", "stress", "and"),
        ("underlined", "marked", "and"),
        ("today", "now", "marked"),
    ],
)
def test_a_change_never_slides_words_out_from_under_a_drawing_on_part_of_the_line(
    mine, word, typed, stays
):
    doc = upload(mine, _marked_page()).json()
    span = next(span for span in doc["spans"] if word in span["text"])
    edit = {"kind": "replace", "span_id": span["id"], "text": span["text"].replace(word, typed)}

    saved = _saved_letters(mine, doc, [{**edit, "strategy": "shrink"}])

    drawn = _MARKED_AT[0] + pymupdf.get_text_length(
        _MARKED[: _MARKED.index(stays)], "helv", _SIZE
    )
    assert_close(
        _letter_x(saved, stays, baseline=_MARKED_AT[1]), drawn, _MOVED, f"where {stays!r} is"
    )


def test_two_marks_meeting_at_a_space_leave_no_text_of_that_space_alone(mine):
    doc = pymupdf.open(stream=_marked_page(), filetype="pdf")
    x, baseline = float(_MARKED_AT[0]), float(_MARKED_AT[1])
    struck_to = x + pymupdf.get_text_length("The contract is", "helv", _SIZE)
    doc[0].draw_line((x, baseline - 4), (struck_to, baseline - 4), width=0.5)

    spans = upload(mine, doc.tobytes()).json()["spans"]

    blank = [span["text"] for span in spans if not span["text"].strip()]
    assert_equal(blank, [], "the texts of only a space")
    assert_equal(spans[0]["text"].strip(), "The contract is", "the struck words")


def test_a_line_in_pieces_of_one_type3_face_is_edited_in_its_own_drawings(mine, tmp_path):
    doc = upload(mine, Path(type3_pieces_at(str(tmp_path / "pieces.pdf"))).read_bytes()).json()
    spans = _line_of(doc, "Da")
    runs = [{"span_id": span["id"], "text": ""} for span in spans]
    edit = {"kind": "replace_runs", "runs": runs, "strategy": "as-is"}
    runs[0]["text"] = "Dale"

    fits = render(mine, doc, [edit], [around(spans[0])]).json()["fits"]
    exported = mine.post(f"/api/documents/{doc['id']}/export", json={"edits": [edit]})

    assert_equal(
        ({span["fidelity"] for span in spans}, {fit["fidelity"] for fit in fits.values()}),
        ({"exact"}, {"exact"}),
        "the verdict before the edit, and the edit's",
    )
    page = pymupdf.open(stream=exported.content, filetype="pdf")[0]
    letters = [
        letter
        for letter in each_letter(page.get_text("rawdict")["blocks"])
        if letter["c"].strip()
    ]
    assert_equal("".join(letter["c"] for letter in letters), "Dale", "the line read back")
    kinds = {kind for _xref, _ext, kind, *_ in page.get_fonts()}
    assert_equal(kinds, {"Type3"}, "the saved page's fonts: the file's own drawings only")
    places = [letter["origin"][0] - spans[0]["origin"][0] for letter in letters]
    advance = places[1]
    off = max(abs(place - advance * number) for number, place in enumerate(places))
    assert_close(off, 0, _MOVED, "how far a letter is from where a redraw sets it")
