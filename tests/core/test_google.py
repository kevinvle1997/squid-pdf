from __future__ import annotations

import io
import json
from collections.abc import Callable
from importlib import resources
from pathlib import Path

import httpx
import pymupdf
import pytest
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTFont
from fontTools.ttLib.tables.TupleVariation import TupleVariation

from squidpdf.core import (
    FontSources,
    Span,
    index_of,
    new_text,
    open_pdf,
)
from squidpdf.core.constants import GOOGLE_FONTS_COMMIT
from squidpdf.core.fonts import google
from squidpdf.core.fonts.catalog import FACES, face_bytes
from squidpdf.core.fonts.coverage import coverage_of
from squidpdf.core.fonts.embedded import FontUnusable
from squidpdf.core.fonts.google import (
    Fetch,
    blob_hash,
    google_fonts,
)
from squidpdf.core.fonts.google_files import GoogleFile, google_file
from tests.conftest import POPPINS, name_two_byte_font
from tests.core.conftest import finished_font, redraw_and_save, square
from tests.helpers import (
    assert_at_most,
    assert_equal,
    assert_false,
    assert_not_in,
    assert_true,
)

_WANTED = "Yearly Hello"
_LACKED = ["Y", "a", "y"]
_POPPINS_PATH = "ofl/poppins/Poppins-Regular.ttf"
_EM = 1000
_WIDE = 200


# Aclonica has no italic, and Roboto, variable only, would be cut at any weight named.
_NOT_GOOGLES = [
    ("Arial", None, "google_not_listed"),
    ("Aclonica-Italic", None, "google_no_cut"),
    ("Assistant-Bold", None, "google_name_reserved"),
]


def _google(font_file: bytes | None) -> tuple[Fetch, list[GoogleFile]]:
    asked: list[GoogleFile] = []

    def fetch(file: GoogleFile) -> bytes | None:
        asked.append(file)
        return font_file

    return fetch, asked


def _wanted_in(span: Span) -> Span:
    return new_text(
        0,
        origin=(72, 200),
        text=_WANTED,
        size=span.size,
        font=span.font,
        font_object=span.font_object,
    )


def _why_substitute(path: str, fetch: Fetch) -> str | None:
    with open_pdf(path, sources=FontSources(google=fetch)) as engine:
        span = next(iter(engine.index()))
        new = _wanted_in(span)
        [report] = engine.assess(index_of([new]))
    return None if report.why is None else report.why.key


def _through(
    download: Callable[[str], bytes], folder: Path, *, cache_only: bool = False
) -> Fetch:
    fetch = google_fonts(folder=folder, cache_only=cache_only, download=download)
    if fetch is None:
        pytest.fail("no way to Google's copies, though a download was handed in")
    return fetch


def _fresh_fetch(
    file: GoogleFile, folder: Path, download: Callable[[str], bytes]
) -> bytes | None:
    return _through(download, folder)(file)


def _failing(url: str) -> bytes:
    raise OSError(f"no route to {url}")


def _not_found(url: str) -> bytes:
    raise httpx.HTTPStatusError(
        "404 Not Found", request=httpx.Request("GET", url), response=httpx.Response(404)
    )


def _returning(data: bytes) -> Callable[[str], bytes]:
    return lambda _url: data


def test_a_letter_no_copy_in_the_file_draws_comes_from_googles_copy_and_is_exact(
    poppins_subset, tmp_path
):
    fetch, asked = _google(POPPINS.read_bytes())
    out = str(tmp_path / "redrawn.pdf")
    with open_pdf(poppins_subset, sources=FontSources(google=fetch)) as engine:
        span = next(iter(engine.index()))
        missing = engine.fit.plan_for(span, _WANTED).missing
        missing_from_google = engine.fit.plan_for(span, "YΩ").missing
        [report] = engine.assess(engine.index())
        redraw_and_save(engine, span, _WANTED, to=out)

    assert_equal((missing, report.state), ([], "exact"), "missing, and fidelity")
    assert_equal(missing_from_google, ["Ω"], "letters Google's copy doesn't draw either")
    assert_equal([file.path for file in asked], ["ofl/poppins/Poppins-Regular.ttf"], "fetched")
    saved = pymupdf.open(out)
    assert_equal(saved[0].get_text().strip(), _WANTED, "the text read back")
    font_files = [
        saved.extract_font(font_object)[-1] for font_object, *_ in saved[0].get_fonts()
    ]
    lending = [file for file in font_files if coverage_of(file).covers("Y")]
    assert_equal(len(lending), 1, "font files on the page that draw a Y")
    assert_at_most(len(lending[0]), len(POPPINS.read_bytes()) - 1, "Google's copy's size")


@pytest.mark.parametrize(
    ("font_file", "why"),
    [
        (None, "google_not_fetched"),
        (b"not a font", "google_unreadable"),
        (face_bytes(FACES["Liberation Sans Regular"]), "copy_other_widths"),
    ],
    ids=["not fetched", "not a font", "another font's widths"],
)
def test_a_google_copy_that_cant_lend_leaves_the_line_to_a_similar_font_saying_why(
    poppins_subset, font_file, why
):
    fetch, _asked = _google(font_file)
    with open_pdf(poppins_subset, sources=FontSources(google=fetch)) as engine:
        span = next(iter(engine.index()))
        missing = engine.fit.plan_for(span, _WANTED).missing
        [report] = engine.assess(index_of([_wanted_in(span)]))

    said = None if report.why is None else report.why.key
    assert_equal((missing, said), (_LACKED, why), "letters Poppins lacks, and why")


def test_bytes_the_pinned_commit_doesnt_have_are_not_used_or_kept(tmp_path):
    poppins = POPPINS.read_bytes()
    file = GoogleFile("ofl/poppins/Poppins-Regular.ttf", blob_hash(poppins), None)

    tampered = _fresh_fetch(file, tmp_path, _returning(b"not the font"))
    assert_equal(tampered, None, "what bytes of another hash give")
    assert_false(any(tmp_path.rglob("*.ttf")), "anything kept after a mismatch")

    got = _fresh_fetch(file, tmp_path, _returning(poppins))
    assert_equal(got, poppins, "what the pinned file's own bytes give")
    assert_equal(_fresh_fetch(file, tmp_path, _failing), poppins, "from the cache")


def _variable_font() -> bytes:
    builder = FontBuilder(_EM, isTTF=True)
    builder.setupGlyphOrder([".notdef", "A"])
    builder.setupCharacterMap({ord("A"): "A"})
    builder.setupGlyf({".notdef": TTGlyphPen(None).glyph(), "A": square()})
    builder.setupHorizontalMetrics({".notdef": (500, 0), "A": (500, 50)})
    return finished_font(builder, family="Madeup", before_saving=_bolder_is_wider)


def _bolder_is_wider(builder: FontBuilder) -> None:
    builder.setupFvar(axes=[("wght", 100, 400, 900, "Weight")], instances=[])
    moved = [(0, 0), (0, 0), (_WIDE, 0), (_WIDE, 0), (0, 0), (_WIDE, 0), (0, 0), (0, 0)]
    builder.setupGvar({"A": [TupleVariation({"wght": (0, 1, 1)}, moved)]})


def test_a_variable_font_is_cut_to_the_weight_and_the_cut_is_checked_when_read(tmp_path):
    variable = _variable_font()
    file = GoogleFile("ofl/madeup/Madeup[wght].ttf", blob_hash(variable), 700)

    got = _fresh_fetch(file, tmp_path, _returning(variable))
    if got is None:
        pytest.fail("no copy was had")
    cut = TTFont(io.BytesIO(got))
    assert_not_in("fvar", cut, "the cut still varies")
    assert_equal(cut["hmtx"]["A"][0], 620, "A's width at weight 700")
    again = _fresh_fetch(file, tmp_path, _failing)
    assert_true(again == got, "the cut is read back from the cache")

    (tmp_path / GOOGLE_FONTS_COMMIT / file.source).write_bytes(got[:-1])
    assert_equal(_fresh_fetch(file, tmp_path, _failing), None, "a cut gone bad")


def test_a_font_google_doesnt_have_is_never_fetched(pdf):
    fetch, asked = _google(POPPINS.read_bytes())
    with open_pdf(pdf, sources=FontSources(google=fetch)) as engine:
        for span in engine.index():
            engine.fit.plan_for(span, "Ωxyzq")
    assert_equal(asked, [], "files fetched")
    for font, descriptor, why in _NOT_GOOGLES:
        with pytest.raises(FontUnusable) as raised:
            google_file(font, descriptor)
        assert_equal(raised.value.reason.key, why, f"why Google has no file for {font}")


def _described_as(path: str, out: Path, *, name: str, described: dict[str, str]) -> str:
    doc = pymupdf.open(path)
    [(font_object, *_)] = doc[0].get_fonts()
    # A space in a PDF name is written #20.
    inner = name_two_byte_font(doc, font_object, name.replace(" ", "#20"))
    _kind, descriptor_reference = doc.xref_get_key(inner, "FontDescriptor")
    descriptor = int(descriptor_reference.split()[0])
    for key, value in described.items():
        doc.xref_set_key(descriptor, key, value)
    doc.save(out)
    return str(out)


# Flags 33 is the fixture's 32 plus fixed width; 1 << 18 is ForceBold.
_WEIGHTS_SAID = [
    ("Poppins-Regular", {"FontWeight": "640"}, None, "Poppins Bold"),
    ("Poppins-Regular", {"Flags": str(32 | 1 << 18)}, "Poppins-Regular.ttf", "Poppins Bold"),
    ("Poppins-Light,Bold", {}, "Poppins-Light.ttf", "Poppins Bold"),
    ("Syncopate", {"FontWeight": "600"}, None, "Liberation Sans Bold"),
    ("CourierPrime-Medium", {"Flags": "33"}, None, "Liberation Mono Regular"),
    ("IBMPlexMono-SmBld", {"Flags": "33"}, "IBMPlexMono-SemiBold.ttf", "IBM Plex Mono Bold"),
]


@pytest.mark.parametrize(("name", "described", "file_name", "face"), _WEIGHTS_SAID)
def test_google_is_asked_only_for_the_font_s_own_weight_one_of_nine(
    poppins_subset, tmp_path, name, described, file_name, face
):
    path = _described_as(
        poppins_subset, tmp_path / "described.pdf", name=name, described=described
    )
    fetch, asked = _google(None)
    with open_pdf(path, sources=FontSources(google=fetch)) as engine:
        span = next(iter(engine.index()))
        drawn_in = engine.fit.substitute(span, _WANTED, plan=engine.fit.plan_for(span, _WANTED))
    asked_for = [Path(file.path).name for file in asked]
    said = _why_substitute(path, fetch)

    expected = (
        ([], face, "google_no_cut")
        if file_name is None
        else ([file_name], face, "google_not_fetched")
    )
    assert_equal((asked_for, drawn_in, said), expected, "the file asked for, the face, why")


def test_the_vendored_family_list_was_read_from_the_pinned_commit():
    listed = resources.files("squidpdf").joinpath("fonts", "google-families.json")
    commit = json.loads(listed.read_text())["commit"]
    assert_equal(commit, GOOGLE_FONTS_COMMIT, "the list's commit")


@pytest.mark.parametrize(
    ("download", "others_tried"),
    [(_failing, 0), (_not_found, 1)],
    ids=["no answer", "an answer without the file"],
)
def test_a_failed_download_holds_back_every_file_only_when_nothing_answered(
    tmp_path, download, others_tried
):
    poppins = POPPINS.read_bytes()
    asked: list[str] = []

    def answering(url: str) -> bytes:
        asked.append(url)
        return poppins

    file = GoogleFile("ofl/poppins/Poppins-Bold.ttf", "a hash never asked for", None)
    other = GoogleFile(_POPPINS_PATH, blob_hash(poppins), None)

    def by_file(url: str) -> bytes:
        return download(url) if url == google.raw_url(file.path) else answering(url)

    fetch = _through(by_file, tmp_path)
    fetch(file)
    fetch(other)
    assert_equal(len(asked), others_tried, "downloads of another file tried")
