from __future__ import annotations

import base64
import io
import json
import re
import zlib
from collections.abc import Callable, Collection
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, cast

import pymupdf
import pytest
from fontTools.misc import eexec
from fontTools.misc.psCharStrings import T1CharString
from fontTools.subset import Subsetter
from fontTools.ttLib import TTFont

from squidpdf.core import Message, Param, Rect, words
from squidpdf.core.fonts.catalog import FACES, face_bytes
from squidpdf.core.pdf.driver import PdfDriver
from squidpdf.core.pdf.mupdf import open_driver
from squidpdf.documents import store
from squidpdf.editing import constants as editing_constants
from tests.api.conftest import (
    InProcess,
    MovingAfterAnErase,
    Place,
    around,
    drawn_page,
    render,
    span_starting,
    upload,
    verdicts_of,
)
from tests.conftest import (
    CHOSEN,
    NAME_COPIES,
    NOT_XML_COPIES,
    OTHER_LINE,
    REDACTED_NAME,
    SIGNED,
    TAGGED_LINES,
    cannot_cut,
    each_letter,
    field_line_of,
    new_object,
    new_stream,
    not_erasing,
    to_unicode,
    with_hidden_copies,
)
from tests.helpers import (
    assert_close,
    assert_equal,
    assert_false,
    assert_in,
    assert_not_in,
    assert_problem,
    assert_true,
)

_SKIPPED = "Squid-Skipped-Edits"
_NOTICES = "Squid-Notices"
_HEADER = "CONFIDENTIAL"
_LINES = ["First page", "Second page", "Third page"]
_NUMBER = "4111 1111 1111 1111"
# Its line, drawn with an fi ligature; its "US" is in the kept line's "en-US" too.
_CARD_LINE = f"A US card on \ufb01le: {_NUMBER}"
_CARD = f"A US card on file {_NUMBER}"
_KEPT = "Keep this line"
_SCAN = f"{_CARD.lower().replace(' ', '_')}.png"
_SQUARE = "10 10 20 20 re f"  # a filled square, drawn inside marked content to keep it
_AROUND_SQUARE = f"/Span <</ActualText ({_CARD})>> BDC {_SQUARE} EMC"
_LIGATURES = (
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica"
    "/Encoding<</Type/Encoding/BaseEncoding/WinAnsiEncoding/Differences[1/fi]>>>>"
)
# Its end of data (>) against its EI.
_HEX_IMAGE = "BI /W 1 /H 1 /BPC 8 /CS /G /F /AHx ID 00>EI"
# Its 16 raw bytes hold " EI (" and end in an E an I follows: only their count ends them.
_UNFILTERED_IMAGE = "BI /W 4 /H 4 /BPC 8 /CS /G ID\r\n\0 EI (" + "\0" * 9 + "EI ( EI"
_FORM = {"Type": "/XObject", "Subtype": "/Form", "BBox": "[0 0 100 100]"}
_TILING = {
    "PatternType": "1",
    "PaintType": "1",
    "TilingType": "1",
    "BBox": "[0 0 20 20]",
    "XStep": "20",
    "YStep": "20",
    "Resources": "<<>>",
}
_TYPE3 = (
    "<</Type/Font/Subtype/Type3/FontBBox[0 0 1000 1000]/FontMatrix[0.001 0 0 0.001 0 0]"
    "/Encoding<</Type/Encoding/Differences[120/x]>>/FirstChar 120/LastChar 120/Widths[1000]"
    "/CharProcs<</x {letter} 0 R>>>>"
)
_PLACES = (
    "drawing",
    "properties",
    "form",
    "pattern",
    "smask",
    "type3",
    "annotation",
    "nul",
)
_TRAILER = -1  # PyMuPDF's xref for the file's trailer
_HIDDEN_COPY = re.compile(r"/(ActualText|Alt|E)\s*\(([^)]*)\)")


@pytest.fixture(scope="module")
def three_pages() -> bytes:
    """The header repeats, so a redaction read on the wrong page finds it and fails."""
    doc = pymupdf.open()
    for line in _LINES:
        page = doc.new_page()
        page.insert_text((72, 72), _HEADER, fontname="helv", fontsize=10)
        page.insert_text((72, 100), line, fontname="helv", fontsize=12)
    return doc.tobytes()


@pytest.fixture
def three(mine, three_pages) -> dict:
    return upload(mine, three_pages).json()


def _redact(span: dict) -> dict:
    return {"kind": "redact", "span_id": span["id"]}


def _new_text_at(span: dict, text: str, origin: list[float]) -> dict:
    return {"kind": "insert", "page": span["page"], "origin": origin, "text": text, "size": 11}


def _over(span: dict, text: str) -> dict:
    return _new_text_at(span, text, [span["bbox"]["x0"] + 40, span["bbox"]["y1"]])


def _export(
    client,
    doc: dict,
    edits: list[dict],
    *,
    pages: list[int] | None = None,
    language: str = "en",
):
    body = {"edits": edits} if pages is None else {"edits": edits, "pages": pages}
    headers = {"Accept-Language": language}
    return client.post(f"/api/documents/{doc['id']}/export", json=body, headers=headers)


def _opened(response) -> pymupdf.Document:
    kind = response.headers["content-type"]
    assert_equal((response.status_code, kind), (200, "application/pdf"), response.text[:200])
    return pymupdf.open(stream=response.content, filetype="pdf")


def _info(pdf: pymupdf.Document, key: str) -> str:
    return pdf.xref_get_key(_TRAILER, f"Info/{key}")[1]


def _changed_at(pdf: pymupdf.Document) -> datetime:
    return datetime.strptime(_info(pdf, "ModDate"), "D:%Y%m%d%H%M%SZ").replace(tzinfo=UTC)


def _files(doc: dict) -> list[str]:
    folder = store.root() / doc["id"]
    return sorted(str(path.relative_to(folder)) for path in folder.rglob("*"))


def _lines(pdf: pymupdf.Document) -> list[list[str]]:
    return [page.get_text().splitlines() for page in pdf.pages()]


def _page_objects(pdf: pymupdf.Document) -> int:
    types = [pdf.xref_get_key(xref, "Type")[1] for xref in range(1, pdf.xref_length())]
    return types.count("/Page")


def test_a_face_that_could_not_be_cut_down_is_said_in_a_header_and_the_file_still_comes(
    app, mine, doc, monkeypatch, pseudo
):
    monkeypatch.setattr(app.state, "pool", InProcess())
    monkeypatch.setattr(Subsetter, "subset", cannot_cut)
    monkeypatch.setitem(words.CATALOGS[pseudo], "face_not_trimmed", "{font} ENTIÈRE")
    span = span_starting(doc, 0, "Made")  # its font is only named, so a face we ship redraws it
    edit = {"kind": "replace", "span_id": span["id"], "text": span["text"]}

    response = _export(mine, doc, [edit], language=pseudo)

    assert_in(span["text"], _lines(_opened(response))[0], "the redrawn page's lines")
    said = response.headers[_NOTICES]
    assert_true(said.isascii(), f"the header is ASCII: {said!r}")
    font = "Liberation Serif Regular"
    expected = [
        {
            "kind": "file",
            "detail": f"{font} ENTIÈRE",
            "code": "face_not_trimmed",
            "params": {"font": font},
        }
    ]
    assert_equal(json.loads(said), expected, "what came out other than asked")
    assert_equal(response.headers["Content-Language"], pseudo, "the language it's said in")


def test_a_redaction_the_check_cannot_confirm_downloads_nothing(app, mine, doc, monkeypatch):
    monkeypatch.setattr(app.state, "documents", store.FolderStore(not_erasing))
    span = span_starting(doc, 1, "Invoices")
    covered = span_starting(doc, 1, "Delivery")
    kept = _files(doc)

    edits = [
        _redact(covered),
        _over(covered, "March"),
        _redact(span),
        _over(span, "Hello there"),
    ]
    response = _export(mine, doc, edits, pages=[1, 0])

    assert_problem(response, "redaction_failed", 422)
    said = words.sentence("redaction_failed").format(text=span["text"], page=2)
    assert_equal(response.json()["detail"], said, "what the user reads")
    assert_equal(_files(doc), kept, "the document's files after the export")


_TWO_NUMBERS_LINE = "Card 4421 then 9918 ends"
_FIRST_NUMBER = range(5, 9)
_SECOND_NUMBER = range(15, 19)


def _with_a_card_line(*, two_byte: bool = False) -> bytes:
    """In Helvetica, a letter a byte; or embedded, as PyMuPDF writes a font file: two."""
    doc = pymupdf.open()
    page = doc.new_page()
    font = "helv"
    if two_byte:
        font = "sans"
        page.insert_font(fontname=font, fontbuffer=face_bytes(FACES["Liberation Sans Regular"]))
    page.insert_text((72, 100), _TWO_NUMBERS_LINE, fontname=font, fontsize=12)
    doc.set_metadata({"title": _TWO_NUMBERS_LINE})
    return doc.tobytes()


@pytest.fixture(scope="module")
def marked() -> bytes:
    return _marked_pdf(_PLACES)


_ZLIB_HEADER = b"\x78\x01"
_AFTER_AN_EI = f" EI[ ] pop {_AROUND_SQUARE} ".encode()


def _stored_flate(*blocks: bytes) -> bytes:
    stored = [_stored_block(block, last=False) for block in blocks]
    checksum = zlib.adler32(b"".join(blocks)).to_bytes(4, "big")
    return _ZLIB_HEADER + b"".join(stored) + _stored_block(b"", last=True) + checksum


def _stored_block(block: bytes, *, last: bool) -> bytes:
    size = len(block)
    return (
        bytes([last])
        + size.to_bytes(2, "little")
        + (size ^ 0xFFFF).to_bytes(2, "little")
        + block
    )


def _a85_holding_end() -> str:
    """Its ASCII85 pixels spell an EI and the card line."""
    text = f"EI\n({_CARD})"
    pixels = base64.a85decode(text.encode(), ignorechars=b" \n")
    image = f"BI /W {len(pixels)} /H 1 /BPC 8 /CS /G /F /A85 ID {text}~> EI"
    return f"/Figure <</Alt (A figure)>> BDC {image} EMC"


@dataclass(frozen=True, slots=True)
class _Tile:
    pattern: str
    drawing: str | bytes


_LINE_IN_UTF16_HEX = f"<FEFF{_CARD.encode('utf-16-be').hex()}>"
_TILES = {
    # A dictionary MuPDF can't read but draws on past.
    "pattern": _Tile(
        "P0", f"/Span <</ActualText (Logo) /Bad>> BDC {_SQUARE} EMC {_AROUND_SQUARE}"
    ),
    # A NUL, where MuPDF stops reading.
    "nul": _Tile("P3", f"/Span <</ActualText (Ref\\000{_CARD})>> BDC {_SQUARE} EMC"),
    # Alone from here: a dictionary MuPDF can't read, so a check must read its text.
    "unreadable": _Tile(
        "P1", f"/Span <</ActualText {_LINE_IN_UTF16_HEX} /Bad>> BDC {_SQUARE} EMC"
    ),
    # A reader ending the image at its first EI reads the line as marked content.
    "image_bytes": _Tile(
        "P13", f"BI /W 200 /H 1 /BPC 8 /CS /G ID {f'EI {_AROUND_SQUARE}':<200} EI"
    ),
    # MuPDF reads every Flate block; a reader stopping at the dot reads on.
    "image_flate_tail": _Tile(
        "P17",
        b"BI /W 1 /H 1 /BPC 8 /CS /G /F /Fl ID " + _stored_flate(b"\0", _AFTER_AN_EI) + b" EI",
    ),
    # A reader takes non-hex letters as 0s; a count of hex digits alone runs past the line.
    "image_hex_letters": _Tile(
        "P21",
        f"BI /W 4 /H 1 /BPC 8 /CS /G /F /AHx ID 00gggggg00EI[ ] pop {_AROUND_SQUARE} > EI",
    ),
    # A reader ends ASCII85 at its ~>, or once it has its pixels, so the line is only pixels.
    "a85_holding_end": _Tile("P19", _a85_holding_end()),
}


def _tiled(doc: pymupdf.Document, resources: int, tile: _Tile) -> list[str]:
    stream = new_stream(doc, tile.drawing, **_TILING)
    doc.xref_set_key(resources, f"Pattern/{tile.pattern}", f"{stream} 0 R")
    return [f"/Pattern cs /{tile.pattern} scn {_SQUARE}"]


def _in_an_e(_doc: pymupdf.Document, _page: pymupdf.Page, _resources: int) -> list[str]:
    return [f"/Span <</E ({_CARD})>> BDC {_SQUARE} EMC"]


def _in_properties(doc: pymupdf.Document, _page: pymupdf.Page, resources: int) -> list[str]:
    doc.xref_set_key(resources, "Properties/MC0", f"<</ActualText ({_CARD})>>")
    return [f"/Span /MC0 BDC {_SQUARE} EMC"]


def _in_a_form(doc: pymupdf.Document, _page: pymupdf.Page, resources: int) -> list[str]:
    alt = f"/Figure <</Alt (A scan: {_SCAN})>> BDC {_SQUARE} EMC"
    figure = new_stream(doc, alt, **_FORM)
    doc.xref_set_key(resources, "XObject/Fm0", f"{figure} 0 R")
    return ["/Fm0 Do"]


def _in_a_soft_mask(doc: pymupdf.Document, _page: pymupdf.Page, resources: int) -> list[str]:
    group = new_stream(doc, _AROUND_SQUARE, **_FORM, Group="<</S/Transparency>>")
    mask = f"<</SMask<</S/Luminosity/G {group} 0 R>>>>"
    doc.xref_set_key(resources, "ExtGState/GS0", mask)
    return [f"q /GS0 gs {_SQUARE} Q"]


def _in_a_type3_letter(doc: pymupdf.Document, _page: pymupdf.Page, resources: int) -> list[str]:
    letter = new_stream(doc, f"1000 0 d0 {_HEX_IMAGE} {_AROUND_SQUARE}")
    font = new_object(doc, _TYPE3.format(letter=letter))
    doc.xref_set_key(resources, "Font/T3", f"{font} 0 R")
    return ["BT /T3 12 Tf 72 500 Td (x) Tj ET"]


def _in_an_annotation(doc: pymupdf.Document, page: pymupdf.Page, _resources: int) -> list[str]:
    annotation = page.add_rect_annot(pymupdf.Rect(300, 300, 400, 330))
    _kind, appearance = doc.xref_get_key(annotation.xref, "AP/N")
    appearance_drawing = f"{_UNFILTERED_IMAGE} {_AROUND_SQUARE}"
    doc.update_stream(int(appearance.split()[0]), appearance_drawing.encode())
    return []


def _tag_naming(doc: pymupdf.Document, link: int, page: pymupdf.Page) -> None:
    """A Link tag naming the link (an OBJR) after the text it sits on, as tagged files do."""
    tags = new_object(doc)
    kids = f"[0 <</Type/OBJR/Obj {link} 0 R>>]"
    tag = new_object(
        doc, f"<</Type/StructElem/S/Link/P {tags} 0 R/Pg {page.xref} 0 R/K {kids}>>"
    )
    doc.update_object(
        tags, f"<</Type/StructTreeRoot/K {tag} 0 R/ParentTree <</Nums [0 {tag} 0 R]>>>>"
    )
    doc.xref_set_key(doc.pdf_catalog(), "StructTreeRoot", f"{tags} 0 R")


def _in_a_link_off_its_page(
    doc: pymupdf.Document, page: pymupdf.Page, _resources: int
) -> list[str]:
    """In no page's Annots, as a tool that only unlisted the link leaves it: a tag names it."""
    target = f"<</S/URI/URI(https://files.example/{_SCAN})>>"
    link = new_object(doc, f"<</Type/Annot/Subtype/Link/Rect[0 0 9 9]/A {target}>>")
    _tag_naming(doc, link, page)
    return []


_ELSEWHERE: dict[str, Callable[[pymupdf.Document, pymupdf.Page, int], list[str]]] = {
    "drawing": _in_an_e,
    "properties": _in_properties,
    "form": _in_a_form,
    "smask": _in_a_soft_mask,
    "type3": _in_a_type3_letter,
    "annotation": _in_an_annotation,
    "link_off_its_page": _in_a_link_off_its_page,
}


def _marked_pdf(places: Collection[str]) -> bytes:
    """Most wrap a square: MuPDF's erase drops marked content it empties, and its Properties."""
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_font(fontname="helv")
    _kind, resources = doc.xref_get_key(page.xref, "Resources")
    resources_xref = int(resources.split()[0])
    doc.xref_set_key(resources_xref, "Font/Lig", _LIGATURES)
    number = f"({_NUMBER}) Tj"
    if "drawing" in places:
        number = f"/Span <</ActualText ({_NUMBER})>> BDC {number} EMC"
    kept = f"<</Lang (en-US) /ActualText ({_KEPT})>>"
    drawing = [f"/Span {kept} BDC BT /helv 12 Tf 72 700 Td ({_KEPT}) Tj ET EMC"]
    for place in places:
        if place in _TILES:
            drawing += _tiled(doc, resources_xref, _TILES[place])
            continue
        drawing += _ELSEWHERE[place](doc, page, resources_xref)
    drawing.append(f"BT /Lig 12 Tf 72 600 Td (A US card on \\001le: ) Tj {number} ET")
    contents = new_stream(doc, "\n".join(drawing))
    doc.xref_set_key(page.xref, "Contents", f"{contents} 0 R")
    return doc.tobytes()


# A save's id is random and its dates the clock's: either can spell any digits.
_SAVES_OWN = re.compile(r"/ID\s*\[[^\]]*\]|/(?:CreationDate|ModDate)\s*\([^)]*\)")


def _everything_in(pdf: pymupdf.Document) -> str:
    return _SAVES_OWN.sub(
        "",
        " ".join(
            f"{pdf.xref_object(xref)} {pdf.xref_stream(xref) or b''!r}"
            for xref in range(1, pdf.xref_length())
        ),
    )


def _hidden_copies_in(pdf: pymupdf.Document) -> list[tuple[str, str]]:
    # A set: an object packed in an object stream is read twice, alone and in the stream.
    return sorted(set(_HIDDEN_COPY.findall(_everything_in(pdf))))


@dataclass(frozen=True, slots=True, eq=False)
class _KeepingDriver:
    driver: PdfDriver

    def rewrite_hidden_copies(self, page: int, rewritten: Callable[[str], str]) -> None: ...

    def rewrite_document_hidden_copies(self, rewritten: Callable[[str], str]) -> None: ...

    def drop_signatures(self) -> None: ...

    def __getattr__(self, name: str) -> Any:
        return getattr(self.driver, name)


def _keeping_hidden_copies(path: str) -> PdfDriver:
    # A PdfDriver through __getattr__, which mypy reads and ty doesn't yet.
    return cast(PdfDriver, _KeepingDriver(open_driver(path)))


def test_a_redaction_leaves_no_hidden_copy_of_its_words_on_the_page(mine, marked):
    doc = upload(mine, marked).json()
    card = span_starting(doc, 0, "A US card")

    response = _export(mine, doc, [_redact(card)])

    saved = _opened(response)
    expected = [
        ("ActualText", _KEPT),
        ("ActualText", "Logo"),
        ("ActualText", "Ref"),
        ("Alt", "A scan: .png"),
    ]
    assert_equal(_hidden_copies_in(saved), expected, "the hidden copies left in the file")
    assert_in("(en-US)", _everything_in(saved), "the kept line's language, no hidden copy")
    assert_not_in(_NUMBER, _everything_in(saved), "the card number, anywhere in the file")
    assert_equal(_lines(saved), [[_KEPT, "x"]], "the page's lines, the Type3 letter's after")


@pytest.mark.parametrize(
    "place",
    [
        "drawing",
        "form",
        "annotation",
        "link_off_its_page",
        "unreadable",
        "image_bytes",
        "image_flate_tail",
        "image_hex_letters",
    ],
)
def test_a_hidden_copy_still_in_the_saved_file_downloads_nothing(app, mine, monkeypatch, place):
    monkeypatch.setattr(app.state, "documents", store.FolderStore(_keeping_hidden_copies))
    doc = upload(mine, _marked_pdf([place])).json()
    card = span_starting(doc, 0, "A US card")

    response = _export(mine, doc, [_redact(card)])

    assert_problem(response, "redaction_failed", 422)
    said = words.sentence("redaction_failed").format(text=_CARD_LINE, page=1)
    assert_equal(response.json()["detail"], said, "what the user reads")


def test_an_image_whose_bytes_only_hold_an_ei_still_downloads(mine):
    doc = upload(mine, _marked_pdf(["a85_holding_end"])).json()
    card = span_starting(doc, 0, "A US card")

    response = _export(mine, doc, [_redact(card)])

    assert_equal(_lines(_opened(response)), [[_KEPT]], "the page's lines")


def test_a_hidden_copy_the_redaction_cannot_rewrite_is_warned_at_render_and_refused_at_export(
    mine,
):
    doc = upload(mine, _marked_pdf(["unreadable"])).json()
    card = span_starting(doc, 0, "A US card")
    edits = [_redact(card)]

    rendered = render(mine, doc, edits, [around(card)], scale=1).json()
    exported = _export(mine, doc, edits)

    said = words.render(Message("not_redacted", {"text": card["text"], "page": 1}))
    expected = {"verified": False, "hidden_copies": ["screen_reader_text"], "message": said}
    assert_equal(verdicts_of(rendered), {card["id"]: expected}, "what render says of it")
    notices = [(notice["span_id"], notice["code"]) for notice in rendered["notices"]]
    assert_equal(notices, [(card["id"], "not_redacted")], "render's notices")
    assert_problem(exported, "redaction_failed", 422)


def test_new_text_over_a_redaction_sharing_a_word_with_it_is_named_at_render_and_export(
    mine, doc
):
    made = span_starting(doc, 0, "Made on")
    edits = [_redact(made), _over(made, "on")]

    exported = _export(mine, doc, edits)
    rendered = render(mine, doc, edits, [{"page": 0}], scale=1).json()

    assert_problem(exported, "redaction_covered", 422)
    said = words.sentence("redaction_covered").format(page=1)
    assert_equal(exported.json()["detail"], said, "what the user reads")
    covered = words.sentence("covered_by_new_text")
    assert_equal(rendered["redactions"][made["id"]]["message"], covered, "what render says")
    notices = [(notice["span_id"], notice["code"]) for notice in rendered["notices"]]
    assert_equal(notices, [(made["id"], "covered_by_new_text")], "render's notices")


def test_new_text_over_a_redaction_sharing_no_word_with_it_downloads_without_the_redaction(
    mine, doc
):
    made = span_starting(doc, 0, "Made on")
    response = _export(mine, doc, [_redact(made), _over(made, "Hello there")])

    first_page = _lines(_opened(response))[0]
    assert_equal(first_page, ["SERVICES AGREEMENT", "Hello there"], "the first page's lines")


def test_a_redaction_leaves_no_copy_of_its_words_anywhere_the_file_keeps_one(mine):
    doc = upload(mine, with_hidden_copies(NAME_COPIES)).json()
    name = span_starting(doc, 0, REDACTED_NAME)

    response = _export(mine, doc, [_redact(name)])

    saved = _opened(response)
    expected = {
        "title": ("string", "Notes on"),
        "author": ("null", "null"),
        "xmp": ["Notes on"],
        "page_xmp": ["Notes on"],
        "annotation_xmp": ["Notes on"],
        "bookmark": (("string", "Visit by"), ("string", "")),
        "note": ("Call", "", "Visit", ("null", "null")),
        "free_text": "Ask",
        "stale_free_text": ("Ring", "Ring"),
        "field": ("", ("null", "null"), ("null", "null")),
        "undrawable_field": (("string", ""), ("null", "null")),
        "choice": (CHOSEN, ("array", f"[({CHOSEN})]")),
        "multi_choice": (
            ("array", f"[({CHOSEN})]"),
            ("array", f"[({CHOSEN})]"),
            ("null", "null"),
        ),
        "unlisted_field": "",
        "tooltip": ("string", "Signature of"),
        "widget_contents": ("string", "Phone of"),
        "seed_value": ("null", "null"),
        "button": ("dict", "<</CA(Email)>>"),
        "stamp": ("null", "null"),
        "tag": ("string", "Photo of"),
    }
    assert_equal(_kept_in(saved), expected, "what each place holds")
    assert_not_in("Quill", _everything_in(saved), "the name, anywhere in the file")
    expected_lines = [[OTHER_LINE, "Ask", "Ring", "APPROVED", CHOSEN, CHOSEN, "SIGN", "Email"]]
    assert_equal(
        _lines(saved), expected_lines, "the page's lines, the comments' and the fields'"
    )


@pytest.mark.parametrize("hidden_copy", ["title", "xmp", "field", "stamp_in_image"])
def test_each_hidden_copy_a_redaction_leaves_in_the_file_downloads_nothing(
    app, mine, monkeypatch, hidden_copy
):
    monkeypatch.setattr(app.state, "documents", store.FolderStore(_keeping_hidden_copies))
    doc = upload(mine, with_hidden_copies([hidden_copy])).json()
    name = span_starting(doc, 0, REDACTED_NAME)

    rendered = render(mine, doc, [_redact(name)], [around(name)], scale=1).json()
    response = _export(mine, doc, [_redact(name)])

    verified = rendered["redactions"][name["id"]]["verified"]
    assert_equal(verified, False, "whether render said the words were gone")
    assert_problem(response, "redaction_failed", 422)
    said = words.sentence("redaction_failed").format(text=REDACTED_NAME, page=1)
    assert_equal(response.json()["detail"], said, "what the user reads")


@pytest.mark.parametrize("hidden_copy", NOT_XML_COPIES)
def test_metadata_that_is_not_xml_goes_whole_once_it_holds_a_redacted_word(mine, hidden_copy):
    doc = upload(mine, with_hidden_copies([hidden_copy])).json()
    name = span_starting(doc, 0, REDACTED_NAME)

    response = _export(mine, doc, [_redact(name)])

    saved = _opened(response)
    metadata = saved.xref_get_key(saved.pdf_catalog(), "Metadata")
    assert_equal(metadata, ("null", "null"), "the metadata stream the catalog names")
    assert_not_in("Quill", _everything_in(saved), "the name, anywhere in the file")


def test_a_redaction_in_a_signed_document_takes_every_signature_away(mine):
    doc = upload(mine, with_hidden_copies(["signature"])).json()
    name = span_starting(doc, 0, REDACTED_NAME)

    rendered = render(mine, doc, [_redact(name)], [around(name)], scale=1).json()
    response = _export(mine, doc, [_redact(name)])

    said = words.sentence("signatures_removed")
    told = {"verified": True, "hidden_copies": ["signatures"], "message": said}
    assert_equal(verdicts_of(rendered), {name["id"]: told}, "what render says of it")
    expected = (["null"], "null", "null")
    assert_equal(_signatures_in(_opened(response)), expected, "the signatures, Perms and DSS")


def test_a_signed_document_exported_with_no_redaction_keeps_its_signatures(mine):
    doc = upload(mine, with_hidden_copies(SIGNED)).json()
    line = span_starting(doc, 0, OTHER_LINE)
    edits = [{"kind": "replace", "span_id": line["id"], "text": "Other lane"}]

    edited = _export(mine, doc, edits)

    expected = (["xref"] * 3, "dict", "dict")
    assert_equal(_signatures_in(_opened(edited)), expected, "the edited file's signatures")


def _signatures_in(pdf: pymupdf.Document) -> tuple[list[str], str, str]:
    """A signature reads "xref"; a key the file leaves out, "null"."""
    catalog = pdf.pdf_catalog()
    values = [pdf.xref_get_key(field.xref, "V")[0] for field in pdf[0].widgets()]
    return values, pdf.xref_get_key(catalog, "Perms")[0], pdf.xref_get_key(catalog, "DSS")[0]


_TYPED_CHANGED_AT = "2024-05-04T09:00:00Z"
_TYPED_PRODUCER = "Acrobat Distiller"
_TYPED_XMP = (
    '<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>'
    '<x:xmpmeta xmlns:x="adobe:ns:meta/">'
    '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">'
    '<rdf:Description xmlns:xmp="http://ns.adobe.com/xap/1.0/"'
    ' xmlns:xmpMM="http://ns.adobe.com/xap/1.0/mm/" xmlns:dc="http://purl.org/dc/elements/1.1/"'
    ' xmlns:pdf="http://ns.adobe.com/pdf/1.3/" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/"'
    ' xmlns:xmpTPg="http://ns.adobe.com/xap/1.0/t/pg/" rdf:about=""'
    f' xmp:ModifyDate="{_TYPED_CHANGED_AT}" xmpMM:DocumentID="xmp.did:3F2A9C"'
    ' pdf:Trapped="False" pdfaid:part="2" pdfaid:conformance="B">'
    "<xmp:CreateDate>2024-05-03T10:00:00Z</xmp:CreateDate>"
    f"<xmp:MetadataDate>{_TYPED_CHANGED_AT}</xmp:MetadataDate>"
    f"<pdf:Producer>{_TYPED_PRODUCER}</pdf:Producer>"
    "<xmpMM:InstanceID>uuid:5d3c0f12-2024-11e9</xmpMM:InstanceID>"
    "<dc:format>application/pdf</dc:format>"
    "<pdf:PDFVersion>1.7</pdf:PDFVersion>"
    "<xmpTPg:NPages>12</xmpTPg:NPages>"
    "</rdf:Description></rdf:RDF></x:xmpmeta>"
    '<?xpacket end="w"?>'
)
_TYPED_LINE = "Begin to end: ID did 2024 05 application PDF False 12"


@pytest.fixture(scope="module")
def typed_metadata() -> bytes:
    pdf = pymupdf.open()
    pdf.new_page().insert_text((72, 100), _TYPED_LINE, fontname="helv", fontsize=12)
    pdf.set_xml_metadata(_TYPED_XMP)
    return pdf.tobytes()


def test_a_redaction_leaves_the_metadatas_wrapper_and_typed_values_as_they_were(
    mine, typed_metadata
):
    doc = upload(mine, typed_metadata).json()
    line = span_starting(doc, 0, "Begin")

    rendered = render(mine, doc, [_redact(line)], [around(line)], scale=1).json()
    response = _export(mine, doc, [_redact(line)])

    places = rendered["redactions"][line["id"]]["hidden_copies"]
    assert_equal(places, [], "the places render names")
    saved = _opened(response)
    assert_equal(saved.get_xml_metadata(), _with_mark(_TYPED_XMP, saved), "the metadata")
    assert_equal(_info(saved, "Producer"), "squidpdf", "the program the Info names")


def _with_mark(xmp: str, pdf: pymupdf.Document) -> str:
    changed_at = _changed_at(pdf).strftime("%Y-%m-%dT%H:%M:%SZ")
    return xmp.replace(_TYPED_PRODUCER, "squidpdf").replace(_TYPED_CHANGED_AT, changed_at)


def _page_xmp_of(pdf: pymupdf.Document, page: pymupdf.Page) -> str:
    _value_type, stream = pdf.xref_get_key(page.xref, "Metadata")
    return pdf.xref_stream(int(stream.split()[0])).decode()


def _annotation_xmp_of(pdf: pymupdf.Document, page: pymupdf.Page) -> str:
    _value_type, comments = pdf.xref_get_key(page.xref, "Annots")
    [stream] = re.findall(r"/Metadata (\d+) 0 R", comments)
    return pdf.xref_stream(int(stream)).decode()


def _kept_in(pdf: pymupdf.Document) -> dict[str, object]:
    page = pdf[0]
    catalog = pdf.pdf_catalog()
    note, free_text, stale_free_text, stamp = page.annots()
    fields = {field.field_name: field for field in page.widgets()}
    field, choice = fields["who"], fields["pick"]
    undrawable, listed = fields["sealed"].xref, fields["team"].xref
    return {
        "title": pdf.xref_get_key(_TRAILER, "Info/Title"),
        "author": pdf.xref_get_key(_TRAILER, "Info/Author"),
        "xmp": re.findall(r">([^<>]+)<", pdf.get_xml_metadata()),
        "page_xmp": re.findall(r">([^<>]+)<", _page_xmp_of(pdf, page)),
        "annotation_xmp": re.findall(r">([^<>]+)<", _annotation_xmp_of(pdf, page)),
        "bookmark": tuple(
            pdf.xref_get_key(catalog, f"Outlines/{end}/Title") for end in ("First", "Last")
        ),
        "note": (
            note.info["content"],
            note.info["title"],
            note.info["subject"],
            pdf.xref_get_key(note.xref, "RC"),
        ),
        "free_text": free_text.info["content"],
        "stale_free_text": (
            stale_free_text.info["content"],
            stale_free_text.get_text().strip(),
        ),
        "field": (
            field.field_value,
            pdf.xref_get_key(field.xref, "DV"),
            pdf.xref_get_key(field.xref, "RV"),
        ),
        "undrawable_field": (
            pdf.xref_get_key(field_line_of(pdf, undrawable)[-1], "V"),
            pdf.xref_get_key(undrawable, "AP"),
        ),
        "choice": (choice.field_value, pdf.xref_get_key(choice.xref, "Opt")),
        "multi_choice": tuple(pdf.xref_get_key(listed, key) for key in ("V", "Opt", "I")),
        "unlisted_field": fields["signed"].field_value,
        "tooltip": pdf.xref_get_key(fields["described"].xref, "TU"),
        "widget_contents": pdf.xref_get_key(fields["phone"].xref, "Contents"),
        "seed_value": pdf.xref_get_key(fields["to_sign"].xref, "SV"),
        "button": pdf.xref_get_key(fields["mail"].xref, "MK"),
        "stamp": pdf.xref_get_key(stamp.xref, "AP"),
        "tag": pdf.xref_get_key(catalog, "StructTreeRoot/K/Alt"),
    }


def _rotate(page: int, degrees: int) -> dict:
    return {"kind": "rotate_page", "page": page, "degrees": degrees}


def _delete(page: int) -> dict:
    return {"kind": "delete_page", "page": page}


def _move(page: int, before: int | None) -> dict:
    return {"kind": "move_page", "page": page, "before": before}


@pytest.mark.parametrize(
    ("ops", "lines", "turns"),
    [
        (
            [_rotate(1, 270), _rotate(1, 180)],
            ["First page", "Second page", "Third page"],
            [0, 90, 0],
        ),
        ([_delete(1)], ["First page", "Third page"], [0, 0]),
    ],
    ids=["turned twice, past a whole turn", "left out"],
)
def test_each_page_op_comes_out_in_the_file(mine, three, ops, lines, turns):
    pdf = _opened(_export(mine, three, ops))

    got = [_lines(pdf)[page][-1] for page in range(pdf.page_count)]
    assert_equal(got, lines, "each page's own line, in order")
    assert_equal([page.rotation for page in pdf.pages()], turns, "each page's turn")


def test_page_ops_fold_in_list_order_and_the_last_page_stays(mine, three):
    ops = [_delete(0), _rotate(0, 90), _delete(1), _delete(2)]

    response = _export(mine, three, ops)

    assert_equal(response.headers[_SKIPPED], "3", "the edits left out")
    assert_equal(_lines(_opened(response)), [[_HEADER, "Third page"]], "the page that stays")
    skipped = render(mine, three, ops, [], scale=1).json()["skipped"]
    said = [(s["edit"], s["code"], s["detail"]) for s in skipped]
    assert_equal(said, [(3, "last_page", words.sentence("last_page"))], "why it was left out")


def test_pages_are_the_final_order_each_once_and_not_one_an_edit_deleted(mine, three):
    moved = _export(mine, three, [_move(0, None)], pages=[0, 2])
    assert_equal(
        [lines[-1] for lines in _lines(_opened(moved))],
        ["First page", "Third page"],
        "pages asked, in the order asked",
    )

    assert_problem(_export(mine, three, [_delete(1)], pages=[0, 1]), "invalid_request", 400)
    assert_problem(_export(mine, three, [], pages=[0, 0]), "invalid_request", 400)


def test_a_redaction_is_read_where_the_page_ops_put_its_page(mine, three):
    ops = [
        _redact(span_starting(three, 0, _HEADER)),
        _move(0, None),
        _rotate(0, 90),
        _delete(1),
    ]

    pdf = _opened(_export(mine, three, ops))

    assert_equal(_lines(pdf), [[_HEADER, "Third page"], ["First page"]], "each page's lines")
    assert_equal([page.rotation for page in pdf.pages()], [0, 90], "each page's turn")


def test_pages_come_out_as_asked_with_redactions_read_where_they_went_or_left_out(mine, three):
    redactions = [_redact(span_starting(three, page, _HEADER)) for page in (0, 1)]

    response = _export(mine, three, redactions, pages=[2, 0])

    expected = [[_HEADER, "Third page"], ["First page"]]
    assert_equal(_lines(_opened(response)), expected, "each page's lines, in order")


@pytest.fixture(scope="module")
def filled_in() -> bytes:
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_text((72, 100), "Name:", fontname="helv", fontsize=12)
    page.add_freetext_annot(pymupdf.Rect(120, 88, 260, 104), "Jane Doe", fontsize=12)
    return doc.tobytes()


def test_an_answer_filled_in_with_a_comment_is_redacted_like_the_page_text(mine, filled_in):
    doc = upload(mine, filled_in).json()
    answer = span_starting(doc, 0, "Jane Doe")

    response = _export(mine, doc, [_redact(answer)])

    assert_equal(_lines(_opened(response)), [["Name:"]], "the page's lines")


def test_a_split_of_a_tagged_file_says_the_tags_went_with_the_pages_left_out(mine, tagged):
    doc = upload(mine, Path(tagged).read_bytes()).json()

    response = _export(mine, doc, [], pages=[0])

    said = json.loads(response.headers[_NOTICES])
    expected = [("file", "tags_dropped", words.sentence("tags_dropped"))]
    got = [(n["kind"], n["code"], n["detail"]) for n in said]
    assert_equal(got, expected, "what came out other than asked")
    saved = _opened(response)
    assert_equal(
        [page.get_text().strip() for page in saved.pages()], TAGGED_LINES[:1], "pages' text"
    )
    # Kept by its tags, the page left out would still be in the file, unseen but readable.
    assert_equal(_page_objects(saved), 1, "page objects in the file")


_OWNER_PASSWORD = "owner"
_AES_256 = 5  # pymupdf.PDF_ENCRYPT_AES_256, which its type stubs leave out
_MAY_PRINT_AND_READ_ALOUD = 4 | 512
_AS_OWNER = 4
_PROTECTION_KEYS = ("Filter", "V", "R", "Length", "P", "EncryptMetadata")


def _owner_only(doc: pymupdf.Document) -> bytes:
    """Some permissions are off, so a download that came out with every one on would show."""
    allowed = _MAY_PRINT_AND_READ_ALOUD
    return doc.tobytes(encryption=_AES_256, owner_pw=_OWNER_PASSWORD, permissions=allowed)


@pytest.fixture(scope="module")
def owner_only(three_pages) -> bytes:
    return _owner_only(pymupdf.open(stream=three_pages, filetype="pdf"))


def _protection_of(pdf_bytes: bytes) -> tuple[list[str], bool]:
    pdf = pymupdf.open(stream=pdf_bytes, filetype="pdf")
    encrypt_entries = [_protection_entry(pdf, key) for key in _PROTECTION_KEYS]
    return encrypt_entries, pdf.authenticate(_OWNER_PASSWORD) == _AS_OWNER


def _assert_protected_as(response, sent: bytes) -> None:
    said = _protection_of(response.content)
    assert_equal(said, _protection_of(sent), "how the download is protected")


def _protection_entry(pdf: pymupdf.Document, key: str) -> str:
    value_type, value = pdf.xref_get_key(_TRAILER, f"Encrypt/{key}")
    if value_type != "xref":
        return value
    number = int(value.split()[0])
    # Naming no object: a reader takes it as null.
    if number >= pdf.xref_length():
        return "null"
    return pdf.xref_object(number, compressed=True)


def test_a_file_with_only_an_owner_password_downloads_protected_as_it_came(mine, owner_only):
    doc = upload(mine, owner_only).json()
    second = span_starting(doc, 1, "Second")
    edits = [{"kind": "replace", "span_id": second["id"], "text": "Page two"}]

    response = _export(mine, doc, edits, pages=[1, 2])

    assert_in("Page two", _lines(_opened(response))[0], "the download's first page")
    _assert_protected_as(response, owner_only)


def test_a_redaction_in_a_file_with_only_an_owner_password_is_checked_and_kept_protected(
    mine, owner_only
):
    doc = upload(mine, owner_only).json()

    response = _export(mine, doc, [_redact(span_starting(doc, 0, "First"))])

    assert_not_in("First page", _lines(_opened(response))[0], "the first page's lines")
    _assert_protected_as(response, owner_only)


_AES_128 = 4  # pymupdf.PDF_ENCRYPT_AES_128


_FIXTURES = Path(__file__).parents[2] / "fixtures"
_PLAIN_XMP_TITLE = "Quarterly report"


def _xmp_objects_in(pdf: pymupdf.Document) -> list[int]:
    return [
        xref
        for xref in range(1, pdf.xref_length())
        if pdf.xref_get_key(xref, "Type") == ("name", "/Metadata")
    ]


# The XMP alone, then named by a page or by PieceInfo too, as some writers leave it.
@pytest.mark.parametrize(
    "name", ["plain_xmp_aes256.pdf", "plain_xmp_shared.pdf", "plain_xmp_pieceinfo.pdf"]
)
def test_a_protected_files_plain_xmp_is_left_out_of_the_download_and_said(mine, name):
    sent = (_FIXTURES / name).read_bytes()
    doc = upload(mine, sent).json()

    response = _export(mine, doc, [])

    notices = [notice["type"] for notice in doc["notices"]]
    assert_in("plain_xmp_dropped", notices, "what the upload said")
    saved = _opened(response)
    assert_equal(_xmp_objects_in(saved), [], "the XMP left in the file")
    assert_equal(_info(saved, "Title"), _PLAIN_XMP_TITLE, "the Info's title")
    _assert_protected_as(response, sent)


def test_a_protected_files_encrypted_xmp_is_kept_and_nothing_is_said(mine, typed_metadata):
    pdf = pymupdf.open(stream=typed_metadata, filetype="pdf")
    sent = pdf.tobytes(encryption=_AES_128, owner_pw=_OWNER_PASSWORD)
    doc = upload(mine, sent).json()

    response = _export(mine, doc, [])

    notices = [notice["type"] for notice in doc["notices"]]
    assert_not_in("plain_xmp_dropped", notices, "what the upload said")
    saved = _opened(response)
    assert_equal(saved.get_xml_metadata(), _with_mark(_TYPED_XMP, saved), "the metadata")
    _assert_protected_as(response, sent)


def test_an_edit_pointing_at_nothing_is_skipped_and_named_in_the_header(mine, doc):
    span = span_starting(doc, 1, "Invoices")
    ninety = span["text"].replace("thirty", "ninety")
    edits = [
        {"kind": "replace", "span_id": "nosuchspan00", "text": "x"},
        {"kind": "replace", "span_id": span["id"], "text": ninety},
        {"kind": "insert", "page": 7, "origin": [72, 700], "text": "Signed", "size": 12},
    ]

    response = _export(mine, doc, edits)

    assert_equal(response.headers[_SKIPPED], "0, 2", "edits left out")
    assert_in("ninety days", _opened(response)[1].get_text(), "the edit that was good")


def test_a_line_the_erase_moves_off_its_box_downloads_nothing(mine, rewritten):
    # The erase sets the line above, its letters still drawn, as MuPDF's can.
    drawing = "BT /F 12 Tf 72 100 Td (Acct 1234 Name) Tj ET"
    doc = rewritten(drawing, ((b"72 100 Td", b"72 114 Td"),))
    span = doc["spans"][0]
    _assert_refused_as_still_drawn(
        mine, doc, span=span, edits=[_redact(span)], regions=[around(span)]
    )


_LEVEL_AND_BELOW = (
    "BT /F 12 Tf 72 100 Td (Acct 1234) Tj ET BT /F 12 Tf 300 100 Td (Spring 2024) Tj ET "
    "BT /F 12 Tf 72 60 Td (Other words) Tj ET"
)


def _off_further_along(origin: Place) -> Place:
    return (0.0, 3.0) if origin[0] >= 300 else (0.0, 0.0)


def test_other_text_an_erase_moves_refuses_the_download_saying_so(app, mine, monkeypatch):
    moving = MovingAfterAnErase(_off_further_along)
    monkeypatch.setattr(app.state, "documents", store.FolderStore(moving))
    doc = upload(mine, drawn_page(_LEVEL_AND_BELOW)).json()
    account = span_starting(doc, 0, "Acct")
    _assert_refused_as_moved(mine, doc, account, [_redact(account)], text=account["text"])


_FURTHER_ALONG = "BT /F 12 Tf 300 100 Td (Spring 2024) Tj ET"


def test_a_replace_that_moves_text_it_did_not_touch_downloads_nothing_saying_so(
    app, mine, monkeypatch
):
    moving = MovingAfterAnErase(_off_further_along)
    monkeypatch.setattr(app.state, "documents", store.FolderStore(moving))
    doc = upload(
        mine, drawn_page("BT /F 14 Tf 72 100 Td (Heading) Tj ET " + _FURTHER_ALONG)
    ).json()
    heading = span_starting(doc, 0, "Heading")
    edits = [{"kind": "replace", "span_id": heading["id"], "text": "Headings"}]

    rendered = render(mine, doc, edits, [around(heading)], scale=1).json()
    response = _export(mine, doc, edits)

    facts: dict[str, Param] = {"text": "Heading", "page": 1}
    assert_problem(response, "replace_moved", 422)
    detail = words.render(Message("replace_moved", facts))
    assert_equal(response.json()["detail"], detail, "what the user reads")
    said = words.render(Message("replace_moved_other_text", facts))
    notices = [(notice["span_id"], notice["detail"]) for notice in rendered["notices"]]
    assert_in((heading["id"], said), notices, "what render says")


def _with_a_split_ligature() -> bytes:
    """Its letter list reads code 1 as "fi": both letters start where the one shape does."""
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_font(fontname="helv")
    _kind, resources = doc.xref_get_key(page.xref, "Resources")
    letters = to_unicode("<00> <FF>", "1 beginbfchar <01> <00660069> endbfchar")
    split = _LIGATURES.replace(">>>>", f">>/ToUnicode {new_stream(doc, letters)} 0 R>>")
    doc.xref_set_key(int(resources.split()[0]), "Font/Lig", split)
    drawing = (
        "BT /Lig 12 Tf 72 700 Td (A \\001le here) Tj ET BT /helv 12 Tf 72 680 Td (Below) Tj ET"
    )
    contents = new_stream(doc, drawing)
    doc.xref_set_key(page.xref, "Contents", f"{contents} 0 R")
    return doc.tobytes()


def test_a_replace_of_a_line_drawn_with_a_ligature_downloads(mine):
    doc = upload(mine, _with_a_split_ligature()).json()
    line = span_starting(doc, 0, "A file")

    response = _export(
        mine, doc, [{"kind": "replace", "span_id": line["id"], "text": "A file"}]
    )

    assert_in("A file", _opened(response)[0].get_text(), "the downloaded page's text")


@pytest.mark.parametrize(
    ("asked", "left"),
    [(range(2, 6), "A here"), (range(7, 11), "A file")],
    ids=["the word drawn with it", "a word after it"],
)
def test_a_redaction_on_a_line_drawn_with_a_ligature_downloads_saying_nothing(
    mine, asked, left
):
    doc = upload(mine, _with_a_split_ligature()).json()
    line = span_starting(doc, 0, "A file")
    edits = [_redact_words(line, asked)]

    rendered = render(mine, doc, edits, [{"page": 0}], scale=1).json()
    response = _export(mine, doc, edits)

    said = rendered["redactions"][line["id"]]
    assert_equal((said["verified"], said["message"]), (True, None), "what render says")
    assert_equal(_opened(response)[0].get_text().split()[:2], left.split(), "the line kept")


type _Script = tuple[tuple[bytes, bytes], ...]


@dataclass(frozen=True, slots=True, eq=False)
class _RewritingDriver:
    driver: Any
    script: _Script

    def erase_text(self, page: int, boxes: list[Rect]) -> list[str]:
        doc = self.driver.doc
        [contents] = doc[page].get_contents()
        drawing = doc.xref_stream(contents)
        for piece, becomes in self.script:
            drawing = drawing.replace(piece, becomes)
        doc.update_stream(contents, drawing)
        return ["" for _box in boxes]

    def __getattr__(self, name: str) -> Any:
        return getattr(self.driver, name)


@dataclass(frozen=True, slots=True)
class _Rewriting:
    """A worker opens the file, so the factory is sent there: no closure."""

    script: _Script

    def __call__(self, path: str) -> PdfDriver:
        # A PdfDriver through __getattr__, which mypy reads and ty doesn't yet.
        return cast(PdfDriver, _RewritingDriver(open_driver(path), self.script))


@pytest.fixture
def rewritten(app, mine, monkeypatch) -> Callable[[str, _Script], dict]:
    """Uploads a drawing whose erase then rewrites its page by the script, as MuPDF's may."""

    def uploaded(drawing: str, script: _Script) -> dict:
        monkeypatch.setattr(app.state, "documents", store.FolderStore(_Rewriting(script)))
        return upload(mine, drawn_page(drawing)).json()

    return uploaded


# Helvetica at 12: "Acct " is 26.676 wide, each digit 6.672.
_ACCT_LINE = (
    "BT /F 12 Tf 20 100 Td (Acct ) Tj ET BT /F 12 Tf 46.676 100 Td (1234) Tj ET "
    "BT /F 12 Tf 73.364 100 Td ( Name) Tj ET "
)
_ERASED = (b"46.676 100 Td (1234)", b"46.676 100 Td ()")
_OTHER = "BT /F 12 Tf 20 60 Td (Other) Tj ET "
_ZED = "BT /F 12 Tf 200 100 Td (Zed) Tj ET "


def _assert_refused_as_moved(
    mine,
    doc: dict,
    span: dict,
    edits: list[dict],
    *,
    text: str,
    regions: list[dict] | None = None,
):
    regions = [{"page": 0}] if regions is None else regions
    rendered = render(mine, doc, edits, regions, scale=1).json()
    response = _export(mine, doc, edits)

    said = rendered["redactions"][span["id"]]
    facts: dict[str, Param] = {"text": text, "page": 1}
    moved = words.render(Message("moved_other_text", facts))
    assert_equal((said["verified"], said["message"]), (False, moved), "what render says")
    assert_problem(response, "redaction_moved", 422)
    assert_equal(response.json()["params"], facts, "the words and the page, unsaid")
    detail = words.render(Message("redaction_moved", facts))
    assert_equal(response.json()["detail"], detail, "what the user reads")


def _assert_refused_as_still_drawn(
    mine, doc: dict, *, span: dict, edits: list[dict], regions: list[dict]
) -> None:
    rendered = render(mine, doc, edits, regions, scale=1).json()
    response = _export(mine, doc, edits)

    verified = rendered["redactions"][span["id"]]["verified"]
    assert_equal(verified, False, "whether render said the words were gone")
    assert_problem(response, "redaction_failed", 422)


def _assert_downloads_saying(
    mine, doc: dict, *, span: dict, edits: list[dict], text: str, said: str
) -> None:
    rendered = render(mine, doc, edits, [{"page": 0}], scale=1).json()
    response = _export(mine, doc, edits)

    verdict = rendered["redactions"][span["id"]]
    message = words.render(Message(said, {"text": text, "page": 1}))
    assert_equal((verdict["verified"], verdict["message"]), (True, message), "what render says")
    assert_not_in(text, _opened(response)[0].get_text(), "the downloaded page's text")


def test_render_and_export_quote_the_same_words_of_two_runs(app, mine, monkeypatch):
    moving = MovingAfterAnErase(_off_further_along)
    monkeypatch.setattr(app.state, "documents", store.FolderStore(moving))
    drawing = "BT /F 12 Tf 72 100 Td (Acct 1234 Name) Tj ET " + _FURTHER_ALONG
    doc = upload(mine, drawn_page(drawing)).json()
    account = span_starting(doc, 0, "Acct")
    edits = [_redact_words(account, each) for each in (range(0, 4), range(10, 14))]

    rendered = render(mine, doc, edits, [around(account)], scale=1).json()
    response = _export(mine, doc, edits)

    facts: dict[str, Param] = {"text": "Acct … Name", "page": 1}
    message = rendered["redactions"][account["id"]]["message"]
    assert_equal(message, words.render(Message("moved_other_text", facts)), "render says")
    assert_problem(response, "redaction_moved", 422)
    assert_equal(response.json()["params"]["text"], "Acct … Name", "the words export names")


_ONTO = (_ERASED, (b"73.364 100 Td", b"140 100 Td"))


def test_the_rest_of_a_line_set_along_onto_nothing_else_downloads_saying_so(mine, rewritten):
    doc = rewritten(_ACCT_LINE + "BT /F 12 Tf 150 91 Td (ZED) Tj ET", _ONTO)
    account = span_starting(doc, 0, "Acct")
    edits = [_redact_words(account, range(5, 9))]
    _assert_downloads_saying(
        mine, doc, span=account, edits=edits, text="1234", said="rest_of_line_moved"
    )


def _assert_refused_as_taking_other_text(mine, doc: dict, span: dict, edits: list[dict]):
    rendered = render(mine, doc, edits, [{"page": 0}], scale=1).json()
    response = _export(mine, doc, edits)

    said = rendered["redactions"][span["id"]]
    facts: dict[str, Param] = {"text": "1234", "page": 1}
    took = words.render(Message("took_other_text", facts))
    assert_equal((said["verified"], said["message"]), (False, took), "what render says")
    assert_problem(response, "redaction_took_other_text", 422)
    detail = words.render(Message("redaction_took_other_text", facts))
    assert_equal(response.json()["detail"], detail, "what the user reads")


@pytest.mark.parametrize(
    "script",
    [
        (_ERASED, (b"( Name)", b"( Nam)")),
        (_ERASED, (b"73.364 100 Td ( Name)", b"73.364 100 Td ( ame)")),
        (_ERASED, (b"(Other)", b"(Othe)")),
    ],
    ids=[
        "a letter of the rest of its line",
        "the rest of its line a letter back, its first letter gone",
        "a letter of another line",
    ],
)
def test_a_letter_a_redaction_did_not_take_drawn_nowhere_refuses_the_download(
    mine, rewritten, script
):
    doc = rewritten(_ACCT_LINE + _OTHER, script)
    account = span_starting(doc, 0, "Acct")
    edits = [_redact_words(account, range(5, 9))]
    _assert_refused_as_taking_other_text(mine, doc, account, edits)


def test_letters_an_erase_at_an_angle_takes_past_the_words_refuse_the_download(mine):
    # MuPDF's erase takes every letter the words' upright box reaches: at an angle, others too.
    drawing = "BT /F 12 Tf 0.7071 0.7071 -0.7071 0.7071 72 72 Tm (Acct 1234 Name) Tj ET"
    doc = upload(mine, drawn_page(drawing)).json()
    account = span_starting(doc, 0, "Acct")
    edits = [_redact_words(account, range(5, 9))]
    _assert_refused_as_taking_other_text(mine, doc, account, edits)


@dataclass(frozen=True, slots=True, eq=False)
class _UnboxedDriver:
    driver: Any

    def drawn_glyph_boxes(self, page: int) -> list[Rect] | None:
        return None

    def __getattr__(self, name: str) -> Any:
        return getattr(self.driver, name)


@dataclass(frozen=True, slots=True)
class _Unboxed:
    script: _Script

    def __call__(self, path: str) -> PdfDriver:
        rewriting = _RewritingDriver(open_driver(path), self.script)
        # A PdfDriver through __getattr__, which mypy reads and ty doesn't yet.
        return cast(PdfDriver, _UnboxedDriver(rewriting))


def test_a_rest_whose_letters_can_t_be_boxed_refuses_saying_it_couldn_t_be_checked(
    app, mine, monkeypatch
):
    script = (_ERASED, (b"73.364 100 Td", b"63.364 100 Td"))
    monkeypatch.setattr(app.state, "documents", store.FolderStore(_Unboxed(script)))
    doc = upload(mine, drawn_page(_ACCT_LINE)).json()
    account = span_starting(doc, 0, "Acct")
    edits = [_redact_words(account, range(5, 9))]

    rendered = render(mine, doc, edits, [{"page": 0}], scale=1).json()
    response = _export(mine, doc, edits)

    said = rendered["redactions"][account["id"]]
    unchecked = words.render(Message("not_checked", {"text": "1234", "page": 1}))
    assert_equal((said["verified"], said["message"]), (False, unchecked), "what render says")
    assert_problem(response, "redaction_unchecked", 422)
    detail = words.render(Message("redaction_unchecked", {"text": "1234", "page": 1}))
    assert_equal(response.json()["detail"], detail, "what the user reads")


def test_a_redaction_pointing_at_nothing_fails_the_export(mine, doc):
    response = _export(mine, doc, [{"kind": "redact", "span_id": "nosuchspan00"}])
    assert_problem(response, "bad_reference", 422)


def test_a_redaction_of_words_its_line_does_not_have_fails_the_export(mine):
    doc = upload(mine, _with_a_card_line()).json()
    card = span_starting(doc, 0, "Card")

    response = _export(mine, doc, [{"kind": "redact", "span_id": card["id"], "range": [9, 5]}])

    assert_problem(response, "bad_range", 422)
    said = words.sentence("bad_range").format(span_id=card["id"])
    assert_equal(response.json()["detail"], said, "what the user reads")


def _redact_words(span: dict, asked: range) -> dict:
    return {"kind": "redact", "span_id": span["id"], "range": [asked.start, asked.stop]}


def _letters_drawn(pdf: pymupdf.Document) -> list[tuple[str, float, float]]:
    return [
        (char["c"], round(char["origin"][0], 2), round(char["origin"][1], 2))
        for char in each_letter(pdf[0].get_text("rawdict")["blocks"])
    ]


@pytest.mark.parametrize(
    ("ranges", "title", "two_byte"),
    [
        ([_FIRST_NUMBER, _SECOND_NUMBER], "Card then ends", False),
        ([range(5, 14), range(10, 19)], "Card ends", False),
        ([_FIRST_NUMBER, _SECOND_NUMBER], "Card then ends", True),
    ],
    ids=["both numbers", "overlapping words", "both numbers, two bytes a letter"],
)
def test_words_of_a_line_redacted_go_and_the_rest_stays_where_it_was(
    mine, ranges, title, two_byte
):
    sent = _with_a_card_line(two_byte=two_byte)
    doc = upload(mine, sent).json()
    card = span_starting(doc, 0, "Card")
    before = _letters_drawn(pymupdf.open(stream=sent, filetype="pdf"))

    response = _export(mine, doc, [_redact_words(card, asked) for asked in ranges])

    saved = _opened(response)
    taken = {at for asked in ranges for at in asked}
    kept = [letter for at, letter in enumerate(before) if at not in taken]
    assert_equal(_letters_drawn(saved), kept, "the line's other letters, each where it was")
    assert_equal(_info(saved, "Title"), title, "the title, less the words redacted")
    everything = _everything_in(saved)
    for word in re.finditer(r"\S+", _TWO_NUMBERS_LINE):
        if taken.issuperset(range(word.start(), word.end())):
            assert_not_in(word[0], everything, "a word redacted, anywhere in the file")


def _glyphs_drawn(pdf: pymupdf.Document) -> str:
    letters = (chr(char[0]) for run in pdf[0].get_texttrace() for char in run["chars"])
    return "".join(letter for letter in letters if not letter.isspace())


_ACCOUNT = "BT /F 12 Tf 72 100 Td (Acct 1234 Name) Tj ET"


@pytest.mark.parametrize(
    ("sent", "starts", "asked", "drawn", "title"),
    [
        (
            drawn_page(_ACCOUNT, title="Acct1234Name and 1234Acct"),
            "Acct",
            range(5, 9),
            "AcctName",
            "AcctName and Acct",
        ),
        (
            drawn_page(
                "BT /F 12 Tf 72 100 Td (Acct ) Tj "
                "/Span <</ActualText (9999)>> BDC (1234) Tj EMC ( Name) Tj ET",
                title="Acct 9999 Name",
            ),
            "Acct",
            range(5, 9),
            "",
            "Acct Name",
        ),
    ],
    ids=["joined in the title on either side", "said in other words"],
)
def test_the_words_a_redaction_takes_are_its_own_whole_wherever_the_file_has_them(
    mine, sent, starts, asked, drawn, title
):
    doc = upload(mine, sent).json()
    span = span_starting(doc, 0, starts)

    saved = _opened(_export(mine, doc, [_redact_words(span, asked)]))

    assert_equal(_glyphs_drawn(saved), drawn, "the letters drawn, spaces aside")
    assert_equal(_info(saved, "Title"), title, "the title")


def test_a_span_of_only_a_space_redacted_is_refused_at_once(mine):
    # The space is red, so it's a span of its own; the title ends in a mark, as no word does.
    line = "BT /F 12 Tf 72 100 Td (Total) Tj 1 0 0 rg ( ) Tj 0 g (due) Tj ET"
    doc = upload(mine, drawn_page(line, title="Total due.")).json()
    space = next(span for span in doc["spans"] if span["text"] == " ")

    response = _export(mine, doc, [_redact(space)])

    assert_problem(response, "redaction_failed", 422)


def test_a_link_over_the_line_goes_when_it_holds_the_words_redacted(mine):
    line = "BT /F 12 Tf 72 100 Td (Mail jane@acme.com now) Tj ET"
    doc = upload(mine, drawn_page(line, link=("mailto:jane@acme.com", "Mail"))).json()
    span = span_starting(doc, 0, "Mail")

    saved = _opened(_export(mine, doc, [_redact_words(span, range(5, 18))]))

    assert_equal(saved[0].get_links(), [], "the links left on the page")


def _with_page_keeps(sent: bytes) -> bytes:
    """Each page gets a one-pixel thumbnail and private data holding the words as text."""
    doc = pymupdf.open(stream=sent, filetype="pdf")
    for page in doc.pages():
        thumbnail = new_stream(
            doc,
            bytes(3),
            Type="/XObject",
            Subtype="/Image",
            Width="1",
            Height="1",
            ColorSpace="/DeviceRGB",
            BitsPerComponent="8",
        )
        doc.xref_set_key(page.xref, "Thumb", f"{thumbnail} 0 R")
        doc.xref_set_key(page.xref, "PieceInfo", "<</Editor<</Notes(invoice 4800 draft)>>>>")
    return doc.tobytes()


def _page_keeps(saved: pymupdf.Document) -> list[tuple[str, str]]:
    """Per page, whether its thumbnail and its private data are there, as "null" or its type."""
    return [
        (
            saved.xref_get_key(page.xref, "Thumb")[0],
            saved.xref_get_key(page.xref, "PieceInfo")[0],
        )
        for page in saved.pages()
    ]


def _pictures_in(saved: pymupdf.Document) -> int:
    kinds = (saved.xref_get_key(xref, "Subtype")[1] for xref in range(1, saved.xref_length()))
    return sum(kind == "/Image" for kind in kinds)


def test_a_redaction_takes_its_pages_thumbnail_and_private_data_and_leaves_the_others(mine):
    drawing = "BT /F 12 Tf 72 100 Td (Invoice 4800 paid) Tj ET"
    doc = upload(mine, _with_page_keeps(drawn_page(drawing, pages=2))).json()
    span = span_starting(doc, 0, "Invoice")

    saved = _opened(_export(mine, doc, [_redact_words(span, range(8, 12))]))

    expected = [("null", "null"), ("xref", "dict")]
    assert_equal(_page_keeps(saved), expected, "each page's thumbnail and private data")
    assert_equal(_pictures_in(saved), 1, "the pictures left anywhere in the file")


def test_a_correction_takes_its_pages_thumbnail_and_keeps_the_private_data(mine):
    drawing = "BT /F 12 Tf 72 100 Td (Invoice 4800 paid) Tj ET"
    doc = upload(mine, _with_page_keeps(drawn_page(drawing, pages=2))).json()
    span = span_starting(doc, 0, "Invoice")
    edits = [{"kind": "replace", "span_id": span["id"], "text": "Invoice 4801 paid"}]

    saved = _opened(_export(mine, doc, edits))

    expected = [("null", "dict"), ("xref", "dict")]
    assert_equal(_page_keeps(saved), expected, "each page's thumbnail and private data")


_ADDRESS = "jane@acme.com"


def _tagged_link(sent: bytes, *, on_its_page: bool) -> bytes:
    """A link as a word processor makes and tags it, its Contents the address in UTF-16."""
    doc = pymupdf.open(stream=sent, filetype="pdf")
    page = doc[0]
    [link] = page.get_links()
    said = f"<FEFF{_ADDRESS.encode('utf-16-be').hex()}>"
    doc.xref_set_key(link["xref"], "Contents", said)
    doc.xref_set_key(link["xref"], "StructParent", "0")
    _tag_naming(doc, link["xref"], page)
    if not on_its_page:
        doc.xref_set_key(page.xref, "Annots", "[]")
    return doc.tobytes()


def _spellings_of(words: str) -> list[bytes]:
    """As a file may write a string: plain or in UTF-16, and either as hex."""
    written = [words.encode(), words.encode("utf-16-be")]
    return [*written, *(spelled.hex().encode() for spelled in written)]


def _every_byte_of(saved: pymupdf.Document) -> bytes:
    """Each object as written and each stream inflated, in lower case as hex may be either."""
    held = (
        saved.xref_object(xref).encode() + (saved.xref_stream(xref) or b"")
        for xref in range(1, saved.xref_length())
    )
    return b" ".join(held).lower()


@pytest.mark.parametrize("on_its_page", [True, False], ids=["on its page", "off every page"])
def test_a_tagged_link_holding_the_words_redacted_leaves_the_file(mine, on_its_page):
    line = f"BT /F 12 Tf 72 100 Td (Mail {_ADDRESS} now) Tj ET"
    linked = drawn_page(line, link=(f"mailto:{_ADDRESS}", _ADDRESS))
    doc = upload(mine, _tagged_link(linked, on_its_page=on_its_page)).json()
    span = span_starting(doc, 0, "Mail")

    saved = _opened(_export(mine, doc, [_redact_words(span, range(5, 18))]))

    everything = _every_byte_of(saved)
    for spelling in _spellings_of(_ADDRESS):
        assert_not_in(spelling, everything, "the address, anywhere in the file")
    tag = saved.xref_get_key(saved.pdf_catalog(), "StructTreeRoot/K/S")
    assert_equal(tag, ("name", "/Link"), "the tag the link had, still in the tree")


_LOWERED = 3


@pytest.mark.parametrize(
    ("limit", "made", "problem"),
    [
        ("MAX_EDITS", lambda span: [_redact(span)] * (_LOWERED + 1), "too_many_edits"),
        (
            "MAX_TEXT_CHARS",
            lambda span: [{"kind": "replace", "span_id": span["id"], "text": "x" * 4}],
            "text_too_long",
        ),
    ],
    ids=["too many edits", "a replacement too long"],
)
def test_an_edit_list_past_a_limit_is_refused(mine, doc, monkeypatch, limit, made, problem):
    monkeypatch.setattr(editing_constants, limit, _LOWERED)
    edits = made(doc["spans"][0])
    assert_problem(_export(mine, doc, edits), problem, 422)


_READ_ALIKE = ("Liberation Serif Regular", "Liberation Sans Regular")
_SERIF_LINE = "Set in the serif"
_SANS_LINE = "Set in the sans"


def _sans_named_as_serif() -> bytes:
    serif = TTFont(io.BytesIO(face_bytes(FACES["Liberation Serif Regular"])))
    sans = TTFont(io.BytesIO(face_bytes(FACES["Liberation Sans Regular"])))
    for record in sans["name"].names:
        serifs = serif["name"].getName(
            record.nameID, record.platformID, record.platEncID, record.langID
        )
        if serifs is not None:
            record.string = serifs.toUnicode()
    renamed = io.BytesIO()
    sans.save(renamed)
    return renamed.getvalue()


@pytest.fixture(scope="module")
def read_alike() -> bytes:
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_font(fontname="serif", fontbuffer=face_bytes(FACES["Liberation Serif Regular"]))
    page.insert_font(fontname="sans", fontbuffer=_sans_named_as_serif())
    page.insert_text((72, 96), _SERIF_LINE, fontname="serif", fontsize=12)
    page.insert_text((72, 140), _SANS_LINE, fontname="sans", fontsize=12)
    return doc.tobytes()


def test_new_text_is_drawn_in_the_font_its_object_names_where_two_read_alike(mine, read_alike):
    doc = upload(mine, read_alike).json()
    [sans_object] = [
        font_object
        for font_object, *_, resource, _ in _fonts_of(read_alike)
        if resource == "sans"
    ]
    serif_line, sans_line = (span_starting(doc, 0, line) for line in (_SERIF_LINE, _SANS_LINE))
    read_as = {line["font"] for line in (serif_line, sans_line)}
    assert_equal(read_as, {serif_line["font"]}, "the two lines' fonts, read by one name")
    insert = {
        "kind": "insert",
        "page": 0,
        "origin": [72, 300],
        "text": "Signed",
        "size": 12,
        "font": sans_line["font"],
        "font_object": sans_object,
    }

    pdf = _opened(_export(mine, doc, [insert]))

    [signed] = pdf[0].search_for("Signed")
    faces = {face: pymupdf.Font(fontbuffer=face_bytes(FACES[face])) for face in _READ_ALIKE}
    widths = {face: font.text_length("Signed", fontsize=12) for face, font in faces.items()}
    drawn_in = min(widths, key=lambda face: abs(widths[face] - signed.width))
    assert_equal(drawn_in, "Liberation Sans Regular", "the face as wide as the new text")


def _fonts_of(pdf_bytes: bytes) -> list[tuple]:
    with pymupdf.open(stream=pdf_bytes, filetype="pdf") as pdf:
        return pdf[0].get_fonts()


def _three_lines() -> bytes:
    """The middle line scaled by 2, as a page with a transform: a redraw must undo it."""
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_text((72, 100), "First line here", fontsize=12)
    middle = b"q 2 0 0 2 10 20 cm BT /helv 6 Tf 31 350 Td (Middle line to edit) Tj ET Q"
    last = b"BT /helv 12 Tf 72 600 Td (Last line) Tj ET"
    [contents] = page.get_contents()
    doc.update_stream(contents, b"\n".join([doc.xref_stream(contents), middle, last]))
    return doc.tobytes()


def test_an_edited_line_reads_where_it_stood_in_the_saved_files_text(mine):
    doc = upload(mine, _three_lines()).json()
    middle = span_starting(doc, 0, "Middle")
    replace = {"kind": "replace", "span_id": middle["id"], "text": "Middle line edited"}

    pdf = _opened(_export(mine, doc, [replace]))

    read = pdf[0].get_text().split("\n")[:3]
    assert_equal(
        read, ["First line here", "Middle line edited", "Last line"], "the page's text"
    )
    [edited] = [span for span in pdf[0].get_text("dict")["blocks"] if "edited" in str(span)]
    x, y = edited["lines"][0]["spans"][0]["origin"]
    assert_close(x, middle["origin"][0], 0.05, "where the edit starts, across")
    assert_close(y, middle["origin"][1], 0.05, "where the edit starts, down")
    contents = b"".join(pdf.xref_stream(xref) for xref in pdf[0].get_contents())
    assert_not_in(b"Redraw", contents, "the marks the redraw was placed by")


# One sentence in two text objects, the date's highlight painted between; `_HIGHLIGHT` is in it.
_HIGHLIGHT = pymupdf.Rect(112, 134, 164, 145)
_HIGHLIGHTED_DATE = (
    "BT /F 12 Tf 72 700 Td (Due by ) Tj ET "
    "1 1 0 rg 111 696 54 13 re f 0 g "
    "BT /F 12 Tf 113.35 700 Td (31 March) Tj ET"
)


@pytest.mark.parametrize(
    ("starts", "typed", "read"),
    [("Due by", "Due on", "Due on 31 March"), (" 31 March", " 30 March", "Due by 30 March")],
)
def test_words_drawn_over_a_highlight_still_show_once_their_line_is_edited(
    mine, starts, typed, read
):
    doc = upload(mine, drawn_page(_HIGHLIGHTED_DATE)).json()
    # The highlight's edge cuts the line in two spans: one before it, one on it.
    span = span_starting(doc, 0, starts)
    replace = {"kind": "replace", "span_id": span["id"], "text": typed}

    pdf = _opened(_export(mine, doc, [replace]))

    assert_equal(pdf[0].get_text().strip(), read, "the line read back")
    highlight = pdf[0].get_pixmap(clip=_HIGHLIGHT)
    assert_false(highlight.is_unicolor, "the highlight is one colour: no word shows on it")


# Each line's text object keeps a setting past the erase, its second line still drawn by it.
_SET_FOR_A_LINE = {
    # Upside down and mirrored by its own size and scaling, set right by the page's flip.
    "a mirroring": "1 0 0 -1 0 792 cm BT /F -12 Tf -100 Tz 72 100 Td (Line to edit) Tj "
    "0 20 Td (Kept below) Tj ET",
    "a rise": "BT /F 12 Tf 4 Ts 72 700 Td (Line to edit) Tj 0 -20 Td (Kept below) Tj ET",
}


@pytest.mark.parametrize("drawing", _SET_FOR_A_LINE.values(), ids=_SET_FOR_A_LINE.keys())
def test_a_line_redrawn_in_a_text_object_with_its_own_settings_starts_where_it_stood(
    mine, drawing
):
    doc = upload(mine, drawn_page(drawing)).json()
    line = span_starting(doc, 0, "Line to edit")
    replace = {"kind": "replace", "span_id": line["id"], "text": "Line to edits"}

    pdf = _opened(_export(mine, doc, [replace]))

    [edited] = [
        each
        for block in pdf[0].get_text("rawdict")["blocks"]
        for each in block["lines"]
        if _letters_of(each).startswith("Line")
    ]
    x, y = edited["spans"][0]["origin"]
    assert_close(x, line["origin"][0], 0.05, "where the edit starts, across")
    assert_close(y, line["origin"][1], 0.05, "where the edit starts, down")
    assert_equal(edited["dir"], (1.0, 0.0), "which way its letters run")


def _letters_of(line: dict) -> str:
    return "".join(letter["c"] for span in line["spans"] for letter in span["chars"])


# A text setting that sets each letter where it stands: a redraw that drops it moves them.
_SET_BY_A_SETTING = {
    "a horizontal scaling": "BT /F 12 Tf 50 Tz 72 700 Td (Line to edit) Tj ET",
    "a word spacing": "BT /F 12 Tf 6 Tw 72 700 Td (Line to edit) Tj ET",
    "both": "BT /F 12 Tf 50 Tz 6 Tw 72 700 Td (Line to edit) Tj ET",
}


@pytest.mark.parametrize("drawing", _SET_BY_A_SETTING.values(), ids=_SET_BY_A_SETTING.keys())
def test_a_line_redrawn_keeps_its_letters_where_its_text_settings_set_them(mine, drawing):
    page = drawn_page(drawing)
    doc = upload(mine, page).json()
    line = span_starting(doc, 0, "Line to edit")
    replace = {"kind": "replace", "span_id": line["id"], "text": "Line to edits"}

    pdf = _opened(_export(mine, doc, [replace]))

    before = _letters_starting(pymupdf.open(stream=page, filetype="pdf")[0], "Line")
    after = _letters_starting(pdf[0], "Line")
    assert_equal(_text_of(after), "Line to edits", "the line read back")
    for was, now in zip(before, after, strict=False):
        assert_close(now["origin"][0], was["origin"][0], 0.05, f"where {was['c']!r} starts")
        assert_close(now["size"], was["size"], 0.05, f"the size {was['c']!r} is drawn at")


def _letters_starting(page: pymupdf.Page, start: str) -> list[dict]:
    """Each letter of the line, with the size its span is drawn at."""
    [letters] = [
        [{**letter, "size": span["size"]} for span in line["spans"] for letter in span["chars"]]
        for block in page.get_text("rawdict")["blocks"]
        for line in block["lines"]
        if _letters_of(line).startswith(start)
    ]
    return letters


def _text_of(letters: list[dict]) -> str:
    return "".join(letter["c"] for letter in letters)


_JUSTIFIED_SIZE = 12
_WORD_GAP = 6.0  # past what a redraw may move a word and still be exact
_JUSTIFIED = ("Notices", "shall", "be", "sent", "to", "the", "address", "below", "and")
# Each piece of a line that ends in a space, and how far past it the next piece is set.
_GAP_AFTER_EACH_SPACE = [(f"{word} ", _WORD_GAP) for word in _JUSTIFIED]
_GAP_BEFORE_THE_LAST_SPACE = [
    *_GAP_AFTER_EACH_SPACE[:-1],
    (_JUSTIFIED[-1], _WORD_GAP),
    (" ", 0.0),
]
_ONE_GAP_CLOSED = [
    (piece, 0.0 if piece == "sent " else gap) for piece, gap in _GAP_AFTER_EACH_SPACE
]
_JUSTIFIED_LINES = {
    "its last space before its gap, as Chrome prints it": (
        _GAP_AFTER_EACH_SPACE,
        ("exact", None),
        0.0,
    ),
    "its last space after its gap, as LibreOffice sets one before a font change": (
        _GAP_BEFORE_THE_LAST_SPACE,
        ("exact", None),
        0.0,
    ),
    "one gap closed, which a redraw opens as wide as the others": (
        _ONE_GAP_CLOSED,
        ("approximate", "spaced_text"),
        _WORD_GAP,
    ),
}


def _set_piece_by_piece(pieces: list[tuple[str, float]]) -> bytes:
    """One line in a font the file stores, its words set apart as a justified line's are."""
    doc = pymupdf.open()
    page = doc.new_page()
    font = pymupdf.Font("tiro")
    page.insert_font(fontname="emb", fontbuffer=font.buffer)
    x = 72.0
    for text, gap in pieces:
        page.insert_text((x, 300), text, fontname="emb", fontsize=_JUSTIFIED_SIZE)
        x += font.text_length(text, _JUSTIFIED_SIZE) + gap
    return doc.tobytes()


@pytest.mark.parametrize(
    ("pieces", "verdict", "moved_pt"), _JUSTIFIED_LINES.values(), ids=_JUSTIFIED_LINES.keys()
)
def test_a_justified_line_ending_in_a_space_is_exact_when_a_redraw_keeps_its_words_in_place(
    mine, pieces, verdict, moved_pt
):
    page = _set_piece_by_piece(pieces)
    doc = upload(mine, page).json()
    [line] = doc["spans"]
    # A "u" is as wide as the "n" it replaces: a word moves only if the redraw moves it.
    typed = line["text"].replace("sent", "seut")
    replace = {"kind": "replace", "span_id": line["id"], "text": typed}

    pdf = _opened(_export(mine, doc, [replace]))

    why = None if line["why"] is None else line["why"]["code"]
    assert_equal((line["fidelity"], why), verdict, "the line's verdict, said before the edit")
    assert_equal(pdf[0].get_text(), f"{typed}\n", "the line read back")
    before = _word_starts(pymupdf.open(stream=page, filetype="pdf")[0])
    moved = [abs(now - was) for was, now in zip(before, _word_starts(pdf[0]), strict=True)]
    assert_close(max(moved), moved_pt, 0.05, "how far the redraw moved a word")


def _word_starts(page: pymupdf.Page) -> list[float]:
    return [x0 for x0, *_ in page.get_text("words")]


# The published keys a Type 1 program hides its private part and its drawings with.
_TYPE1_PRIVATE_KEY = 55665
_TYPE1_DRAWING_KEY = 4330
_THROWN_AWAY = b"\0\0\0\0"  # a reader drops the first four bytes it reads back
_TYPE1_SQUARE = [50, 0, "rmoveto", 500, "hlineto", 700, "vlineto", -500, "hlineto", "closepath"]
_TYPE1_ADVANCES = {".notdef": 600, "space": 300, "hyphen": 400, "A": 600, "B": 600}
_TYPE1_CODES = {" ": "space", "-": "hyphen", "A": "A", "B": "B"}
_TYPE1_PLAIN = (
    "%!PS-AdobeFont-1.0: Named 001.000\n10 dict begin\n/FontName /Named def\n"
    "/FontType 1 def\n/PaintType 0 def\n/FontMatrix [0.001 0 0 0.001 0 0] def\n"
    "/FontBBox {0 0 600 700} def\n/Encoding StandardEncoding def\n"
    "currentdict end\ncurrentfile eexec\n"
)
_TYPE1_PRIVATE = (
    "dup /Private 5 dict dup begin\n"
    "/RD {{string currentfile exch readstring pop}} executeonly def\n"
    "/ND {{noaccess def}} executeonly def\n/NP {{noaccess put}} executeonly def\n"
    "/BlueValues [] def\n/password 5839 def\nend\n"
    "/CharStrings {drawings} dict dup begin\n"
)
_TYPE1_END = (
    b"end\nend\nreadonly put\nnoaccess put\n"
    b"dup /FontName get exch definefont pop\nmark currentfile closefile\n"
)
_TYPE1_ZEROS = (b"0" * 64 + b"\n") * 8 + b"cleartomark\n"
_TYPE1_DESCRIPTOR = (
    "<</Type/FontDescriptor/FontName/Named/Flags 4/FontBBox[0 0 600 700]/ItalicAngle 0"
    "/Ascent 700/Descent 0/CapHeight 700/StemV 80/FontFile {file} 0 R>>"
)
_TYPE1_LINE = "A-B A"
# The two ways a file says which letter a Type 1 font's code is.
_TYPE1_WRITERS = {
    "with a letter list, as LibreOffice writes it": True,
    "by its glyphs' names alone, as pdfTeX writes it": False,
}


def _type1_drawing(advance: int, *, inked: bool) -> bytes:
    outline = _TYPE1_SQUARE if inked else []
    drawing = T1CharString(program=[0, advance, "hsbw", *outline, "endchar"])
    drawing.compile()
    compiled = cast(bytes, drawing.bytecode)  # fontTools types it as unset until compiled
    return eexec.encrypt(_THROWN_AWAY + compiled, _TYPE1_DRAWING_KEY)[0]


def _type1_program() -> tuple[bytes, bytes, bytes]:
    """Its plain part, hidden part and closing zeros. A, B and the hyphen are plain squares."""
    private = _TYPE1_PRIVATE.format(drawings=len(_TYPE1_ADVANCES)).encode()
    for name, advance in _TYPE1_ADVANCES.items():
        drawing = _type1_drawing(advance, inked=name not in {".notdef", "space"})
        private += b"/%s %d RD %s ND\n" % (name.encode(), len(drawing), drawing)
    hidden = eexec.encrypt(_THROWN_AWAY + private + _TYPE1_END, _TYPE1_PRIVATE_KEY)[0]
    return _TYPE1_PLAIN.encode(), hidden, _TYPE1_ZEROS


def _set_in_type1(*, letter_list: bool) -> bytes:
    """One line in a Type 1 font, its letters said by a letter list or by glyph names alone."""
    doc = pymupdf.open()
    page = doc.new_page()
    plain, hidden, zeros = _type1_program()
    lengths = {"Length1": plain, "Length2": hidden, "Length3": zeros}
    sizes = {key: str(len(part)) for key, part in lengths.items()}
    font_file = new_stream(doc, plain + hidden + zeros, **sizes)
    descriptor = new_object(doc, _TYPE1_DESCRIPTOR.format(file=font_file))
    codes = range(ord(" "), ord("B") + 1)
    advances = {ord(letter): _TYPE1_ADVANCES[name] for letter, name in _TYPE1_CODES.items()}
    widths = " ".join(str(advances.get(code, 0)) for code in codes)
    letters = _type1_letters(doc, letter_list)
    font = new_object(
        doc,
        f"<</Type/Font/Subtype/Type1/BaseFont/Named/FirstChar {codes[0]}/LastChar {codes[-1]}"
        f"/Widths[{widths}]/FontDescriptor {descriptor} 0 R{letters}>>",
    )
    doc.xref_set_key(page.xref, "Resources", f"<</Font<</F1 {font} 0 R>>>>")
    content = new_stream(doc, f"BT /F1 12 Tf 72 700 Td ({_TYPE1_LINE}) Tj ET")
    doc.xref_set_key(page.xref, "Contents", f"{content} 0 R")
    return doc.tobytes()


def _type1_letters(doc: pymupdf.Document, letter_list: bool) -> str:
    if not letter_list:
        named = " ".join(f"{ord(letter)}/{name}" for letter, name in _TYPE1_CODES.items())
        return f"/Encoding<</Type/Encoding/Differences[{named}]>>"
    listed = " ".join(f"<{ord(letter):02X}> <{ord(letter):04X}>" for letter in _TYPE1_CODES)
    body = f"{len(_TYPE1_CODES)} beginbfchar {listed} endbfchar"
    return f"/ToUnicode {new_stream(doc, to_unicode('<00> <FF>', body))} 0 R"


@pytest.mark.parametrize("letter_list", _TYPE1_WRITERS.values(), ids=_TYPE1_WRITERS.keys())
def test_an_edit_in_a_type_1_font_is_drawn_by_the_font_the_file_had(mine, letter_list):
    doc = upload(mine, _set_in_type1(letter_list=letter_list)).json()
    [line] = doc["spans"]
    replace = {"kind": "replace", "span_id": line["id"], "text": "B-A A"}

    pdf = _opened(_export(mine, doc, [replace]))

    assert_equal(line["fidelity"], "exact", "the line's fidelity, said before the edit")
    # "pfa" is a Type 1 program, which a reader draws only from a font of the Type1 kind.
    fonts = [(kind, file_type) for _object, file_type, kind, *_ in pdf[0].get_fonts(full=True)]
    assert_equal(fonts, [("Type1", "pfa")], "each font's kind, and the kind of file it holds")
    assert_equal(
        pdf[0].get_text(), "B-A A\n", "the line read back, its hyphen and spaces as set"
    )
