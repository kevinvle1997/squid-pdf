from __future__ import annotations

import io
from collections.abc import Callable
from itertools import pairwise
from statistics import median

import pymupdf
import pytest
from fontTools.ttLib import TTFont

from squidpdf.core import (
    APPROXIMATE_REASONS,
    Engine,
    FidelityReport,
    Span,
    green_rate,
    index_of,
    new_text,
    open_pdf,
    words,
)
from squidpdf.core.fonts.catalog import FACES, face_bytes
from tests.conftest import (
    REFERENCED_PAGE,
    TYPE3_TEXTS,
    drawn_with,
    each_letter,
    each_span,
    named_only,
    saved_as,
)
from tests.core.conftest import (
    LIST_MARKER,
    MERGED_TEXTS,
    TABULAR_PERIOD,
    WORDS_APART_EM,
    coded_under,
    redraw_and_save,
)
from tests.helpers import (
    assert_all,
    assert_at_most,
    assert_close,
    assert_equal,
    assert_in,
    assert_not_in,
)

_EM = 1000
_SIZE = 12
_ORIGIN_TOLERANCE_PT = 0.01
_SPACING_EM = 0.001  # past a float's last bits
_SERIF_FLAGS = 2 | 32

_POOLED = "Yearly Hello"
_SAME_PT = 0.01  # how far measure() and the listed widths may part: rounding, no more
_INK_DPI = 144  # fine enough that a 14 pt letter's middle covers many pixels
_INK_LEVEL = 128

_ADVANCES = {"A": 500.0, "B": 550.0, " ": 250.0}


def _drawn(path: str) -> list[dict]:
    return _drawn_on(pymupdf.open(path)[0])


def _drawn_on(page: pymupdf.Page) -> list[dict]:
    return list(each_span(page.get_text("rawdict")["blocks"]))


def _text(span: dict) -> str:
    return "".join(c["c"] for c in span["chars"])


def _font_objects(path: str) -> list[tuple[str, str, str]]:
    """Not object numbers: saving renumbers them."""
    fonts = pymupdf.open(path)[0].get_fonts(full=True)
    return sorted((name, kind, file_type) for _xref, file_type, kind, name, *_ in fonts)


def _said(report: FidelityReport) -> str | None:
    return None if report.why is None else words.render(report.why)


def _describe_report(reports: dict[str, FidelityReport]) -> Callable[[Span], str]:
    return lambda s: f"{s.text!r} -> {reports[s.id].state}"


def test_referenced_font_is_a_substitution(engine):
    reports = {r.span_id: r for r in engine.assess(engine.index())}
    referenced = [s for s in engine.index() if s.page == REFERENCED_PAGE]
    describe = _describe_report(reports)
    assert_all(referenced, lambda s: reports[s.id].state == "substitute", describe)
    look_alikes = {
        "Times-Bold": "Liberation Serif Bold",
        "Times-Roman": "Liberation Serif Regular",
    }
    assert_all(referenced, lambda s: reports[s.id].substitute == look_alikes[s.font], describe)
    assert_all(referenced, lambda s: reports[s.id].same_widths, describe)
    not_stored = words.sentence("font_not_in_file")
    assert_all(referenced, lambda s: _said(reports[s.id]) == not_stored, describe)


@pytest.mark.parametrize(
    ("base_font", "flags", "italic_angle", "face", "same_widths"),
    [
        ("Calibri-Bold", None, 0, "Carlito Bold", True),
        ("IBMPlexSerif-SmBld", None, 0, "IBM Plex Serif Bold", False),
        ("NimbusSomething", _SERIF_FLAGS, -11.5, "Liberation Serif Italic", False),
    ],
)
def test_a_font_only_named_is_redrawn_in_its_look_alike_in_its_own_style(
    tmp_path, base_font, flags, italic_angle, face, same_widths
):
    path = named_only(str(tmp_path / "named.pdf"), base_font, flags, italic_angle=italic_angle)
    out = str(tmp_path / "redrawn.pdf")
    with open_pdf(path) as engine:
        span = next(iter(engine.index()))
        redraw_and_save(engine, span, "Hello again", to=out)
    with open_pdf(path) as engine:
        [report] = engine.assess(engine.index())

    assert_equal((report.substitute, report.same_widths), (face, same_widths), "the report")
    [drawn] = _drawn(out)
    expected = ("Hello again", saved_as(face))
    assert_equal((_text(drawn), drawn["font"]), expected, "what redrew, and in what")


def _serif_described_as_plain(path: str) -> str:
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_font(fontname="q", fontbuffer=face_bytes(FACES["PT Serif Regular"]))
    page.insert_text((72, 96), "Hello there", fontname="q", fontsize=_SIZE)
    doc.subset_fonts()
    for xref in range(1, doc.xref_length()):
        if doc.xref_get_key(xref, "BaseFont")[0] == "name":
            doc.xref_set_key(xref, "BaseFont", "/QQQQQQ+Quillon-Book")
        if doc.xref_get_key(xref, "Type")[1] == "/FontDescriptor":
            doc.xref_set_key(xref, "FontName", "/QQQQQQ+Quillon-Book")
            doc.xref_set_key(xref, "Flags", "32")
            file = int(doc.xref_get_key(xref, "FontFile2")[1].split()[0])
            doc.update_stream(file, _without_os2(doc.xref_stream(file)))
    doc.save(path)
    return path


def _without_os2(file: bytes) -> bytes:
    font = TTFont(io.BytesIO(file))
    del font["OS/2"]
    out = io.BytesIO()
    font.save(out)
    return out.getvalue()


def test_a_serif_its_pdf_doesnt_call_serif_is_redrawn_in_a_serif_by_its_shapes(tmp_path):
    path = _serif_described_as_plain(str(tmp_path / "plain.pdf"))
    out = str(tmp_path / "redrawn.pdf")
    with open_pdf(path) as engine:
        span = next(iter(engine.index()))
        redraw_and_save(engine, span, "Zed", to=out)

    [drawn] = _drawn(out)
    expected = ("Zed", saved_as("Liberation Serif Regular"))
    assert_equal((_text(drawn), drawn["font"]), expected, "what redrew, and in what")


@pytest.mark.parametrize(
    ("fixture", "why", "face"),
    [
        ("symbolic", "font_no_letter_list", "Liberation Sans Regular"),
        ("corrupt", "font_unreadable", "Liberation Sans Regular"),
        ("type3", "font_no_letter_list", "Liberation Sans Bold"),
    ],
    ids=["nothing maps its codes", "MuPDF can't open it", "a Type3, in its own weight"],
)
def test_a_font_that_cant_redraw_itself_is_a_substitute_saying_why(
    request, tmp_path, fixture, why, face
):
    out = str(tmp_path / "redrawn.pdf")
    with open_pdf(request.getfixturevalue(fixture)) as engine:
        span = next(iter(engine.index()))
        [report] = engine.assess(engine.index())
        redraw_and_save(engine, span, "Hi there", to=out)

    said = (report.state, _said(report), report.substitute)
    assert_equal(said, ("substitute", words.sentence(why), face), "fidelity, why, and the face")
    first_drawn = _drawn(out)[0]
    assert_equal(first_drawn["font"], saved_as(face), "what redrew it")


def test_a_type3_font_is_exact_and_redraws_in_its_drawings_and_its_other_copies(
    type3_copies, tmp_path
):
    out = str(tmp_path / "redrawn.pdf")
    hello, yellow = TYPE3_TEXTS
    with open_pdf(type3_copies) as engine:
        span = next(span for span in engine.index() if span.text == hello)
        _x, baseline = span.origin
        report = next(r for r in engine.assess(engine.index()) if r.span_id == span.id)
        missing = engine.fit.plan_for(span, yellow).missing
        redraw_and_save(engine, span, yellow, to=out)

    assert_equal((missing, report.state), ([], "exact"), "missing, and fidelity")
    saved = pymupdf.open(out)[0]
    assert_equal(saved.get_text().split(), [yellow, yellow], "the lines read back")
    assert_equal(_blank_letters(saved), [], "letters drawn with no ink")
    kinds = [kind for _xref, _ext, kind, *_ in saved.get_fonts()]
    assert_equal(kinds, ["Type3", "Type3"], "the saved page's fonts: the file's two copies")
    fonts = {span["font"] for span in _drawn_on(saved)}
    redrawn = {span["font"] for span in _drawn_on(saved) if span["origin"][1] == baseline}
    assert_equal(redrawn, fonts, "the fonts the redraw used: both copies")


def test_a_letter_with_two_codes_is_measured_and_redrawn_in_the_one_the_line_draws(
    tabular_period, tmp_path
):
    out = str(tmp_path / "redrawn.pdf")
    with open_pdf(tabular_period) as engine:
        [span] = engine.index()
        [report] = engine.assess(engine.index())
        redraw_and_save(engine, span, "2.1.", to=out)

    assert_equal((span.text, report.state), (LIST_MARKER, "exact"), "the marker, and fidelity")
    traced = [char for run in pymupdf.open(out)[0].get_texttrace() for char in run["chars"]]
    periods = [glyph for letter, glyph, _origin, _box in traced if chr(letter) == "."]
    assert_equal(
        periods, [TABULAR_PERIOD, TABULAR_PERIOD], "the codes the periods are drawn in"
    )


def test_a_font_reached_only_by_code_is_exact_and_redraws_in_itself(coded, tmp_path):
    out = str(tmp_path / "redrawn.pdf")
    with open_pdf(coded) as engine:
        span = next(iter(engine.index()))
        [report] = engine.assess(engine.index())
        widths, measured = engine.widths(span), engine.fit.measure(span, "BA AB")
        redraw_and_save(engine, span, "BA AB", to=out)

    assert_equal(report.state, "exact", "fidelity of a span its own font draws by code")
    assert_equal(widths, _ADVANCES, "letters it draws, to their advances in the font dict")
    expected_width = sum(_ADVANCES[ch] for ch in "BA AB") * _SIZE / _EM
    assert_equal(round(measured, 4), expected_width, "measured width")
    [before] = _drawn(coded)
    [after] = _drawn(out)
    assert_equal((_text(after), after["font"]), ("BA AB", "Coded"), "what redrew, and in what")
    assert_equal(_font_objects(out), _font_objects(coded), "fonts on the page, none added")
    x0, y0 = before["chars"][0]["origin"]
    x1, y1 = after["chars"][0]["origin"]
    assert_at_most(
        abs(x1 - x0) + abs(y1 - y0), _ORIGIN_TOLERANCE_PT, "points the first glyph moved"
    )
    with open_pdf(out) as saved:
        assert_equal(
            saved.redaction.still_there([span]), [], "the old text left in the saved file"
        )


def test_words_set_apart_in_a_font_reached_by_code_stay_apart_when_redrawn(
    coded_words_apart, tmp_path
):
    out = str(tmp_path / "redrawn.pdf")
    with open_pdf(coded_words_apart) as engine:
        span = next(iter(engine.index()))
        [report] = engine.assess(engine.index())
        measured = engine.fit.measure(span, "BA AB")
        redraw_and_save(engine, span, "BA AB", to=out)

    assert_equal(report.state, "exact", "fidelity of a line its words set apart")
    assert_close(report.word_spacing, WORDS_APART_EM, _SPACING_EM, "its word spacing, in em")
    # Its letters all as wide, so the same ones in another order fill the line as it was.
    assert_close(measured, span.bbox.width, _ORIGIN_TOLERANCE_PT, "measured width")
    before = _origins_of(coded_words_apart)
    after = _origins_of(out)
    assert_equal(len(after), len(before), "letters drawn, the space with them")
    for letter, (was, now) in enumerate(zip(before, after, strict=True)):
        assert_close(now, was, _ORIGIN_TOLERANCE_PT, f"where letter {letter} starts")


def _origins_of(path: str) -> list[float]:
    traced = pymupdf.open(path)[0].get_texttrace()
    return [origin[0] for run in traced for _letter, _glyph, origin, _box in run["chars"]]


def test_words_set_apart_either_side_of_each_space_stay_apart_when_redrawn(
    coded_words_apart_either_side, tmp_path
):
    out = str(tmp_path / "redrawn.pdf")
    with open_pdf(coded_words_apart_either_side) as engine:
        span = next(iter(engine.index()))
        [report] = engine.assess(engine.index())
        measured = engine.fit.measure(span, "BA AB BA")
        redraw_and_save(engine, span, "BA AB BA", to=out)

    assert_equal(report.state, "exact", "fidelity of a line spaced either side of its spaces")
    assert_close(report.word_spacing, WORDS_APART_EM, _SPACING_EM, "its word spacing, in em")
    assert_close(measured, span.bbox.width, _ORIGIN_TOLERANCE_PT, "measured width")
    before = _word_letter_origins_of(coded_words_apart_either_side)
    after = _word_letter_origins_of(out)
    assert_equal(len(after), len(before), "letters drawn in its words")
    for letter, (was, now) in enumerate(zip(before, after, strict=True)):
        assert_close(now, was, _ORIGIN_TOLERANCE_PT, f"where letter {letter} of a word starts")


def _word_letter_origins_of(path: str) -> list[float]:
    """Without the spaces: a redraw sets all of a word's extra space after its space."""
    traced = pymupdf.open(path)[0].get_texttrace()
    chars = (char for run in traced for char in run["chars"])
    return [origin[0] for letter, _glyph, origin, _box in chars if chr(letter) != " "]


def test_a_font_whose_resource_name_has_an_escaped_byte_redraws_in_itself(tmp_path):
    path = coded_under(str(tmp_path / "named.pdf"), "F#E9")
    out = str(tmp_path / "redrawn.pdf")
    with open_pdf(path) as engine:
        span = next(span for span in engine.index() if span.text == "ABBA")
        redraw_and_save(engine, span, "BA AB", to=out)

    lines = sorted((_text(drawn), drawn["font"]) for drawn in _drawn(out))
    assert_equal(
        lines, [("BA", "Coded"), ("BA AB", "Coded")], "what each line reads, and in what"
    )


def test_a_type0_whose_inner_font_points_nowhere_doesnt_stop_an_edit(
    type0_pointing_nowhere, tmp_path
):
    out = str(tmp_path / "redrawn.pdf")
    with open_pdf(type0_pointing_nowhere) as engine:
        span = next(span for span in engine.index() if span.text == "ABBA")
        redraw_and_save(engine, span, "BA AB", to=out)

    lines = sorted(_text(drawn) for drawn in _drawn(out))
    assert_equal(lines, ["BA", "BA AB"], "what each line reads")


def _first_span(engine: Engine) -> Span:
    return next(span for span in engine.index() if span.page == 0)


def _font_files(doc: pymupdf.Document, page: int) -> set[bytes]:
    return {doc.extract_font(font_object)[-1] for font_object, *_ in doc[page].get_fonts()}


def _blank_letters(page: pymupdf.Page) -> list[str]:
    blocks = page.get_text("rawdict")["blocks"]
    return [
        char["c"]
        for char in each_letter(blocks)
        if not char["c"].isspace() and not _inked(page, pymupdf.Rect(char["bbox"]))
    ]


def _inked(page: pymupdf.Page, box: pymupdf.Rect) -> bool:
    quarter = box.width / 4
    middle = pymupdf.Rect(box.x0 + quarter, box.y0, box.x1 - quarter, box.y1)
    samples = page.get_pixmap(clip=middle, dpi=_INK_DPI, alpha=False).samples
    return min(samples) < _INK_LEVEL


def _report_on_new(engine: Engine, span: Span, text: str) -> FidelityReport:
    new = new_text(
        0,
        origin=(72, 200),
        text=text,
        size=span.size,
        font=span.font,
        font_object=span.font_object,
    )
    [report] = engine.assess(index_of([new]))
    return report


def test_a_letter_only_another_pages_copy_draws_is_exact_and_redraws_in_the_files_font(
    merged, tmp_path
):
    out = str(tmp_path / "redrawn.pdf")
    with open_pdf(merged) as engine:
        own, other = list(engine.index())
        missing = engine.fit.plan_for(own, _POOLED).missing
        report = _report_on_new(engine, own, _POOLED)
        widths, others = engine.widths(own), engine.widths(other)
        measured = engine.fit.measure(own, _POOLED)
        redraw_and_save(engine, own, _POOLED, to=out)

    assert_equal((missing, report.state), ([], "exact"), "missing, and fidelity")
    every_letter = set("".join(MERGED_TEXTS))
    assert_equal(every_letter - widths.keys(), set(), "letters the pooled list leaves out")
    assert_equal(widths["Y"], others["Y"], "Y's width, borrowed and in its own copy")
    listed = sum(widths[ch] for ch in _POOLED) * own.size / _EM
    assert_close(measured, listed, _SAME_PT, "measured against listed width")
    saved, original = pymupdf.open(out), pymupdf.open(merged)
    assert_equal(saved[0].get_text().strip(), _POOLED, "the text read back")
    assert_equal(_blank_letters(saved[0]), [], "letters drawn with no ink")
    copies = _font_files(original, 0) | _font_files(original, 1)
    assert_equal(len(copies), 2, "copies of the font in the fixture")
    assert_equal(_font_files(saved, 0), copies, "the font files the redraw used")


@pytest.mark.parametrize(
    ("fixture", "text", "lacked", "why"),
    [
        ("merged_unlike", _POOLED, ["Y", "a", "y"], "copy_other_widths"),
        ("merged_apart", "Yak Hello", ["Y", "a", "k"], "copy_too_few_shared"),
    ],
    ids=["its shared letters are other widths", "it shares too few letters to check"],
)
def test_a_copy_that_cant_be_shown_to_be_the_same_font_lends_nothing(
    request, fixture, text, lacked, why
):
    with open_pdf(request.getfixturevalue(fixture)) as engine:
        span = _first_span(engine)
        missing = engine.fit.plan_for(span, text).missing
        listed = engine.widths(span)
        report = _report_on_new(engine, span, text)

    assert_equal(missing, lacked, "letters page 0's copy lacks")
    assert_not_in(lacked[0], listed, "letters the browser is told it draws")
    said = None if report.why is None else report.why.key
    assert_equal(said, why, "why new text in it is a substitute")


def test_every_way_a_span_can_be_approximate_has_its_sentence():
    for reason in APPROXIMATE_REASONS:
        assert_in(reason, words.CATALOGS[words.ENGLISH], "the ways a span can be approximate")


# 1250 in Arabic digits: numbers, yet they read back reversed.
_ARABIC_DIGITS = {"text": "١٢٥٠", "face": "FreeSerif Regular"}
# Under the least letter spacing a redraw copies, yet closed up it ends a few points short.
_FAINTLY_SPACED = {
    "setting": "0.15 Tc",
    "text": "Terms of payment are thirty days net of any deductions",
}


def test_letter_spaced_text_is_exact_and_a_redraw_sets_its_letters_as_far_apart(tmp_path):
    out = str(tmp_path / "redrawn.pdf")
    with open_pdf(drawn_with(str(tmp_path / "spaced.pdf"), setting="1.5 Tc")) as engine:
        [span] = engine.index()
        [report] = engine.assess(engine.index())
        redraw_and_save(engine, span, "Terms of sale", to=out)

    assert_equal(report.state, "exact", "how the spaced line is judged")
    [drawn] = _drawn(out)
    letters = [char for char in drawn["chars"] if not char["c"].isspace()]
    apart = [
        b["origin"][0] - a["origin"][0] - (a["bbox"][2] - a["bbox"][0])
        for a, b in pairwise(letters)
        if a["origin"][0] < b["origin"][0]
    ]
    assert_equal(_text(drawn), "Terms of sale", "the line read back")
    assert_close(median(apart), 1.5, 0.1, "how far apart the redrawn letters are set")


@pytest.mark.parametrize(
    ("line", "state", "why"),
    [
        ({}, "exact", None),
        ({"setting": "80 Tz"}, "exact", None),
        (_FAINTLY_SPACED, "approximate", "spaced_text"),
        ({"rotate": 90}, "approximate", "turned_text"),
        (_ARABIC_DIGITS, "approximate", "right_to_left_text"),
    ],
    ids=[
        "as its font sets it",
        "narrowed, as a redraw narrows it again",
        "spaced too little to copy, over a long line",
        "turned to read upward",
        "in Arabic digits",
    ],
)
def test_text_a_redraw_wouldnt_match_is_approximate_not_exact(tmp_path, line, state, why):
    path = drawn_with(str(tmp_path / "line.pdf"), **line)

    with open_pdf(path) as engine:
        [report] = engine.assess(engine.index())

    judged = (report.state, None if report.why is None else report.why.key)
    assert_equal(judged, (state, why), "how the line is judged, and why")


def test_a_line_an_export_redrew_is_still_exact_when_opened_again(pdf, tmp_path):
    out = str(tmp_path / "exported.pdf")
    with open_pdf(pdf) as engine:
        index = engine.index()
        [line] = [span for span in index if span.text.startswith("Invoices")]
        typed = "Invoices are due within ten days."
        redraw_and_save(engine, line, typed, to=out)

    with open_pdf(out) as again:
        index = again.index()
        [line] = [span for span in index if span.text.startswith("Invoices")]
        [report] = again.assess(index_of([line]))

    assert_equal((report.state, _said(report)), ("exact", None), "the redrawn line")


def test_the_green_rate_is_the_share_of_spans_that_keep_their_font(engine):
    assert_equal(green_rate(engine.assess(engine.index())), 0.5, "the sample's green rate")
