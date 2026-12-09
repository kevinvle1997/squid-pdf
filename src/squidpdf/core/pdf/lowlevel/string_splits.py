"""MuPDF 1.28.6 writes the gap after a string it cuts one letter short: the line's rest moves.

So before a redaction, each letter it may take gets a string of its own, and none is cut.
"""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass, field, replace
from itertools import groupby

import pymupdf

from squidpdf.core.pdf.lowlevel.lexing import (
    INLINE_IMAGE_END,
    lexer_of,
    read_past_dictionary,
    tokens_in,
)
from squidpdf.core.pdf.lowlevel.objects import (
    bytes_of,
    has_subtype,
    pdf_of,
    put_stream,
    resources_of,
)
from squidpdf.core.pdf.lowlevel.pages import as_pymupdf_rect, to_pdf_matrix, unturned
from squidpdf.core.pdf.lowlevel.sanitizing import sanitizing_factory
from squidpdf.core.pdf.strings import bytes_held
from squidpdf.core.types import Rect

# Wider than MuPDF's own test by this many points: rounding leaves out no letter it takes.
_MARGIN = 0.01
# Two bytes a letter by rule; any other table of a composite font is MuPDF's alone to read.
_TWO_BYTE_ENCODINGS = ("Identity-H", "Identity-V")

type _Edges = tuple[float, float, float, float]  # x0, y0, x1, y1, in PDF space
type _Span = tuple[int, int]  # where a token starts and ends in its stream


def split_strings_at(doc: pymupdf.Document, page: int, boxes: list[Rect]) -> None:
    mu = pymupdf.mupdf
    pdf = pdf_of(doc)
    in_pdf = to_pdf_matrix(doc, page)
    seen = _LettersSeen([_edges_of(as_pymupdf_rect(box) * in_pdf) for box in boxes])
    options = mu.PdfFilterOptions()
    options.recurse = 0
    # As MuPDF's own redaction reads a page: a form's letters, each time the page draws it.
    options.instance_forms = 1
    options.ascii = 1
    options.no_update = 0
    factory = sanitizing_factory(_seeing_filter(seen))
    options.add_factory(factory.internal())
    with unturned(doc, page) as pdf_page:
        mu.pdf_filter_page_contents(pdf, pdf_page, options)
    if not seen.any_may_go():
        return
    page_object = mu.pdf_lookup_page_obj(pdf, page)
    content = mu.pdf_dict_get(page_object, mu.PDF_ENUM_NAME_Contents)
    _split_in(doc, content, resources=resources_of(page_object), seen=iter(seen.text_objects))


@dataclass(slots=True)
class _LettersSeen:
    boxes: list[_Edges]
    # Per text object that drew a letter, in the order drawn: may each of its letters go?
    text_objects: list[list[bool]] = field(default_factory=list)
    current: list[bool] = field(default_factory=list)

    def note(self, letter: pymupdf.mupdf.fz_rect) -> None:
        self.current.append(
            any(
                letter.x0 <= x1 and letter.x1 >= x0 and letter.y0 <= y1 and letter.y1 >= y0
                for x0, y0, x1, y1 in self.boxes
            )
        )

    def end_text_object(self) -> None:
        if self.current:
            self.text_objects.append(self.current)
        self.current = []

    def any_may_go(self) -> bool:
        return any(map(any, self.text_objects))


def _seeing_filter(seen: _LettersSeen) -> pymupdf.mupdf.PdfSanitizeFilterOptions2:
    """MuPDF's own sanitizing filter, dropping nothing, noting each letter as it is drawn."""
    mu = pymupdf.mupdf

    class Seeing(pymupdf.mupdf.PdfSanitizeFilterOptions2):
        def __init__(self) -> None:
            super().__init__()
            self.use_virtual_text_filter()
            self.use_virtual_after_text_object()

        def text_filter(
            self,
            _ctx: object,
            _ucs: object,
            _ucslen: int,
            trm: object,
            ctm: object,
            bbox: object,
            *_rest: object,
        ) -> int:
            seen.note(mu.ll_fz_transform_rect(bbox, mu.ll_fz_concat(trm, ctm)))
            return 0

        def after_text_object(
            self, _ctx: object, _pdf: object, _chain: object, _ctm: object
        ) -> None:
            seen.end_text_object()

    return Seeing()


def _edges_of(box: pymupdf.Rect) -> _Edges:
    return (box.x0 - _MARGIN, box.y0 - _MARGIN, box.x1 + _MARGIN, box.y1 + _MARGIN)


@dataclass(frozen=True, slots=True)
class _ShownString:
    span: _Span
    held: bytes
    code_bytes: int | None  # None: its font's own table says, so its letters aren't counted
    shown_alone: _Span | None = None  # its `Tj`; None for a string of an array

    @property
    def letters(self) -> int | None:
        if not self.held:
            return 0
        if self.code_bytes is None or len(self.held) % self.code_bytes:
            return None
        return len(self.held) // self.code_bytes


@dataclass(slots=True)
class _FontsInForce:
    """The font is graphics state: a `Q` sets back the one its `q` saved."""

    code_bytes: int | None = None
    saved: list[int | None] = field(default_factory=list)

    def read(self, operator: bytes) -> None:
        if operator == b"q":
            self.saved.append(self.code_bytes)
        if operator == b"Q" and self.saved:
            self.code_bytes = self.saved.pop()


def _split_in(
    doc: pymupdf.Document,
    stream: pymupdf.mupdf.PdfObj,
    *,
    resources: pymupdf.mupdf.PdfObj,
    seen: Iterator[list[bool]],
) -> None:
    """`seen` is read on from where the stream before left it, a form's in its turn."""
    mu = pymupdf.mupdf
    written = bytes_of(stream)
    reader, lexbuf = lexer_of(written)
    fonts = _FontsInForce()
    shown: list[_ShownString] = []
    edits: dict[_Span, bytes] = {}
    last_name = ""
    for start, token in tokens_in(reader, lexbuf):
        span = (start, mu.fz_tell(reader))
        word = written[span[0] : span[1]].strip()
        if token == mu.PDF_TOK_OPEN_DICT:
            # A marked content's own strings (its ActualText) draw nothing.
            read_past_dictionary(reader, lexbuf)
        if token == mu.PDF_TOK_NAME:
            last_name = word.removeprefix(b"/").decode("latin-1")
        if token == mu.PDF_TOK_STRING:
            shown.append(_ShownString(span, bytes_held(word), fonts.code_bytes))
        if token != mu.PDF_TOK_KEYWORD:
            continue
        fonts.read(word)
        if word == b"Tf":
            fonts.code_bytes = _code_bytes_of(
                _named(resources, mu.PDF_ENUM_NAME_Font, last_name)
            )
        if word == b"Tj":
            shown[-1] = replace(shown[-1], shown_alone=span)
        if word == b"BT":
            shown = []
        if word == b"ET":
            edits |= _splits_of(shown, seen)
            shown = []
        if word == b"ID":
            # An inline image's data isn't content: past it, at its EI.
            end = INLINE_IMAGE_END.search(written, mu.fz_tell(reader))
            mu.fz_seek(reader, len(written) if end is None else end.end(), 0)
        if word == b"Do":
            form = _named(resources, mu.PDF_ENUM_NAME_XObject, last_name)
            if has_subtype(form, mu.PDF_ENUM_NAME_Form):
                _split_in(doc, form, resources=_resources_in(form, resources), seen=seen)
    if edits:
        put_stream(doc, stream, _edited(written, edits))


def _named(
    resources: pymupdf.mupdf.PdfObj, kind: pymupdf.mupdf.PdfObj, name: str
) -> pymupdf.mupdf.PdfObj:
    mu = pymupdf.mupdf
    return mu.pdf_dict_gets(mu.pdf_dict_get(resources, kind), name)


def _resources_in(
    form: pymupdf.mupdf.PdfObj, around: pymupdf.mupdf.PdfObj
) -> pymupdf.mupdf.PdfObj:
    """A form with none of its own draws with those of what draws it."""
    own = resources_of(form)
    return own if pymupdf.mupdf.pdf_is_dict(own) else around


def _code_bytes_of(font: pymupdf.mupdf.PdfObj) -> int | None:
    mu = pymupdf.mupdf
    if not has_subtype(font, mu.PDF_ENUM_NAME_Type0):
        return 1
    encoding = mu.pdf_dict_get(font, mu.PDF_ENUM_NAME_Encoding)
    if mu.pdf_is_name(encoding) and mu.pdf_to_name(encoding) in _TWO_BYTE_ENCODINGS:
        return 2
    return None


def _splits_of(shown: list[_ShownString], seen: Iterator[list[bool]]) -> dict[_Span, bytes]:
    counts = [string.letters for string in shown]
    # MuPDF notes a text object only once it draws a letter.
    if all(count == 0 for count in counts):
        return {}
    may_go = next(seen, [])
    # A text object whose letters can't be told apart is left as it is, for the check to read.
    if None in counts or sum(filter(None, counts)) != len(may_go):
        return {}
    edits: dict[_Span, bytes] = {}
    first = 0
    for string, count in zip(shown, counts, strict=True):
        edits |= _split_of(string, may_go[first : first + (count or 0)])
        first += count or 0
    return edits


def _split_of(string: _ShownString, may_go: list[bool]) -> dict[_Span, bytes]:
    if not any(may_go) or len(may_go) == 1:
        return {}
    size = string.code_bytes or 1
    codes = [string.held[at : at + size] for at in range(0, len(string.held), size)]
    pieces: list[bytes] = []
    for alone, group in groupby(zip(may_go, codes, strict=True), key=lambda pair: pair[0]):
        together = [code for _may_go, code in group]
        pieces += together if alone else [b"".join(together)]
    written = b"".join(b"<" + piece.hex().encode() + b">" for piece in pieces)
    if string.shown_alone is None:
        return {string.span: written}
    # Several strings are shown by `TJ`, in an array.
    return {string.span: b"[" + written + b"]", string.shown_alone: b"TJ"}


def _edited(written: bytes, edits: dict[_Span, bytes]) -> bytes:
    parts: list[bytes] = []
    read_to = 0
    for (start, end), replacement in sorted(edits.items()):
        parts += [written[read_to:start], replacement]
        read_to = end
    return b"".join([*parts, written[read_to:]])
