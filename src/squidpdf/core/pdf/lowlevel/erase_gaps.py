"""Before an erase, each letter it may take starts a string: the line after keeps its place.

MuPDF 1.28.6 writes the gap after kept letters a letter short, and whole at a string's start.
"""

from __future__ import annotations

import re
from collections.abc import Iterator
from dataclasses import dataclass

import pymupdf

from squidpdf.core.pdf.lowlevel.lexing import lexer_of, tokens_in
from squidpdf.core.pdf.lowlevel.objects import as_written, keys_of, values_of
from squidpdf.core.pdf.strings import bytes_held

# A marked-content point (`MP`), which draws nothing, after each text object an erase reaches.
ERASING_MARK = "/Erasing MP"
_MARK_NAME = b"/Erasing"
_INLINE_IMAGE_END = re.compile(rb"EI(?=[\x00-\x20</]|\Z)")
_IDENTITY_ENCODINGS = ("Identity-H", "Identity-V")
_IDENTITY_CODE_BYTES = 2
_SHOWING = (b"Tj", b"TJ")
_READ = (b"Tf", *_SHOWING, b"MP")
# What MuPDF writes between a text object's end and the marks after it, none of it drawing.
_AROUND_MARKS = (b"q", b"Q", b"MP")
_PRINTABLE = range(0x20, 0x7F)


@dataclass(frozen=True, slots=True)
class ReachedText:
    """A text object an erase reaches, by the letters it draws, counted from 0."""

    letters: int
    touching: frozenset[int]  # those whose box touches an erased box


@dataclass(frozen=True, slots=True)
class _Token:
    start: int
    end: int
    kind: int
    raw: bytes


@dataclass(frozen=True, slots=True)
class _Operation:
    name: bytes
    operands: list[_Token]  # only where they're read, in `_READ`
    end: int
    font: bytes | None  # the resource name the last Tf set, as the stream writes it


@dataclass(frozen=True, slots=True)
class _Marked:
    mark: _Operation
    shown: list[_Operation]  # the Tj and TJ of the text object just before, if any


@dataclass(frozen=True, slots=True)
class _Replaced:
    start: int
    end: int
    by: bytes


@dataclass(frozen=True, slots=True)
class _Cut:
    items: list[bytes]  # the TJ's, as written
    letters: int
    cut: bool  # whether a string was cut


@dataclass(frozen=True, slots=True, eq=False)
class EraseGaps:
    doc: pymupdf.Document

    def split(self, page: int, reached: list[ReachedText]) -> None:
        """`reached` in the order of the marks, which go too.

        Text it can't count by letter stays as it is: the redaction check sees what moves."""
        code_bytes = self._code_bytes_of_fonts(page)
        for xref in self.doc[page].get_contents():
            written = self.doc.xref_stream(xref)
            if _MARK_NAME not in written:
                continue
            marked = _marked_objects(_operations_in(written))
            replaced = [_Replaced(_start_of(each.mark), each.mark.end, b"") for each in marked]
            # Paired by their order: any other count is a mark this didn't put there.
            if len(marked) == len(reached):
                for each, text in zip(marked, reached, strict=True):
                    replaced += _cuts_in(each.shown, text, code_bytes=code_bytes)
            self.doc.update_stream(xref, _with(written, replaced))
            reached = reached[len(marked) :]

    def _code_bytes_of_fonts(self, page: int) -> dict[bytes, int]:
        """By resource name, as the page's content writes it."""
        mu = pymupdf.mupdf
        pdf_page = mu.pdf_page_from_fz_page(self.doc[page].this)
        fonts = mu.pdf_dict_get(mu.pdf_page_resources(pdf_page), mu.PDF_ENUM_NAME_Font)
        code_bytes: dict[bytes, int] = {}
        for name, font in zip(keys_of(fonts), values_of(fonts), strict=True):
            size = _code_bytes_of(font)
            if size is not None:
                code_bytes[as_written(name)] = size
        return code_bytes


def _code_bytes_of(font: pymupdf.mupdf.PdfObj) -> int | None:
    mu = pymupdf.mupdf
    subtype = mu.pdf_dict_get(font, mu.PDF_ENUM_NAME_Subtype)
    if not mu.pdf_name_eq(subtype, mu.PDF_ENUM_NAME_Type0):
        return 1
    encoding = mu.pdf_dict_get(font, mu.PDF_ENUM_NAME_Encoding)
    if mu.pdf_is_name(encoding) and mu.pdf_to_name(encoding) in _IDENTITY_ENCODINGS:
        return _IDENTITY_CODE_BYTES
    return None


def _cuts_in(
    shown: list[_Operation], text: ReachedText, *, code_bytes: dict[bytes, int]
) -> list[_Replaced]:
    replaced: list[_Replaced] = []
    counted = 0
    for show in shown:
        size = None if show.font is None else code_bytes.get(show.font)
        cut = None if size is None else _cut(show, size=size, first=counted, text=text)
        if cut is None:
            return []
        counted += cut.letters
        if cut.cut:
            start = _start_of(show)
            replaced.append(_Replaced(start, show.end, _written_array(cut.items) + b"TJ"))
    return replaced if counted == text.letters else []


def _cut(show: _Operation, *, size: int, first: int, text: ReachedText) -> _Cut | None:
    """None where a string isn't whole letters."""
    mu = pymupdf.mupdf
    items: list[bytes] = []
    letters = 0
    was_cut = False
    for token in show.operands:
        if token.kind in {mu.PDF_TOK_OPEN_ARRAY, mu.PDF_TOK_CLOSE_ARRAY}:
            continue
        if token.kind in {mu.PDF_TOK_INT, mu.PDF_TOK_REAL}:
            items.append(token.raw)
            continue
        if token.kind != mu.PDF_TOK_STRING:
            return None
        held = bytes_held(token.raw)
        if len(held) % size:
            return None
        pieces = list(
            _pieces_of(held, size=size, first=first + letters, touching=text.touching)
        )
        items += [_written_string(piece) for piece in pieces]
        was_cut = was_cut or len(pieces) > 1
        letters += len(held) // size
    return _Cut(items, letters=letters, cut=was_cut)


def _pieces_of(
    held: bytes, *, size: int, first: int, touching: frozenset[int]
) -> Iterator[bytes]:
    """Cut before each letter the erase may take, but the first, which starts it already."""
    start = 0
    for at in range(size, len(held), size):
        if first + at // size in touching:
            yield held[start:at]
            start = at
    yield held[start:]


def _written_string(held: bytes) -> bytes:
    """As MuPDF writes one: in brackets when it's all plain letters, else in hex."""
    if not all(byte in _PRINTABLE for byte in held):
        return b"<" + held.hex().upper().encode() + b">"
    escaped = held.replace(b"\\", b"\\\\").replace(b"(", b"\\(").replace(b")", b"\\)")
    return b"(" + escaped + b")"


def _written_array(items: list[bytes]) -> bytes:
    """Closed up, as MuPDF writes it: a space only between two numbers."""
    written = b""
    for item in items:
        if written and not written.endswith((b")", b">")) and not item.startswith((b"(", b"<")):
            written += b" "
        written += item
    return b"[" + written + b"]"


def _with(written: bytes, replaced: list[_Replaced]) -> bytes:
    """None of `replaced` overlap: each is a mark or a show."""
    pieces: list[bytes] = []
    copied_to = 0
    for each in sorted(replaced, key=lambda each: each.start):
        pieces += [written[copied_to : each.start], each.by]
        copied_to = each.end
    return b"".join([*pieces, written[copied_to:]])


def _start_of(operation: _Operation) -> int:
    return operation.operands[0].start


def _marked_objects(operations: list[_Operation]) -> list[_Marked]:
    """Each mark, with the Tj and TJ of the text object it follows with only marks between."""
    marked: list[_Marked] = []
    shown: list[_Operation] = []
    ended: list[_Operation] = []  # the last text object's, while only marks follow it
    for operation in operations:
        if operation.name == b"BT":
            shown, ended = [], []
            continue
        if operation.name == b"ET":
            ended = shown
            continue
        if operation.name in _SHOWING:
            shown.append(operation)
            continue
        if _is_erasing_mark(operation):
            marked.append(_Marked(operation, ended))
            ended = []
            continue
        if operation.name not in _AROUND_MARKS:
            ended = []
    return marked


def _is_erasing_mark(operation: _Operation) -> bool:
    return operation.name == b"MP" and [token.raw for token in operation.operands] == [
        _MARK_NAME
    ]


def _operations_in(written: bytes) -> list[_Operation]:
    """Each operator, the font in use, and the operands that are read; q and Q keep fonts."""
    mu = pymupdf.mupdf
    operations: list[_Operation] = []
    operands: list[tuple[int, int]] = []  # where each starts, and its kind: most aren't read
    font: bytes | None = None
    saved: list[bytes | None] = []
    reader, lexbuf = lexer_of(written)
    for start, kind in tokens_in(reader, lexbuf):
        if kind != mu.PDF_TOK_KEYWORD:
            operands.append((start, kind))
            continue
        end = mu.fz_tell(reader)
        name = written[start:end].strip()
        read = _tokens_of(written, operands, until=start) if name in _READ else []
        if name == b"Tf" and read:
            font = read[0].raw
        if name == b"q":
            saved.append(font)
        if name == b"Q" and saved:
            font = saved.pop()
        operations.append(_Operation(name, read, end=end, font=font))
        operands = []
        # An inline image's data isn't content: past it, at its EI.
        if name == b"ID":
            past = _INLINE_IMAGE_END.search(written, end)
            mu.fz_seek(reader, len(written) if past is None else past.end(), 0)
    return operations


def _tokens_of(written: bytes, operands: list[tuple[int, int]], *, until: int) -> list[_Token]:
    """Each runs to where the next starts: MuPDF's lexer stops right after a token."""
    ends = [start for start, _kind in operands[1:]] + [until]
    return [
        _token_of(written[start:end], at=start, kind=kind)
        for (start, kind), end in zip(operands, ends, strict=True)
    ]


def _token_of(piece: bytes, *, at: int, kind: int) -> _Token:
    raw = piece.strip()
    start = at + len(piece) - len(piece.lstrip())
    return _Token(start, start + len(raw), kind, raw)
