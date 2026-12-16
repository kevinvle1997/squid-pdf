"""A run with a drawing on only part of it is cut there: a redraw would slide its words off."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import replace
from itertools import pairwise

import squidpdf.core.constants as constants
from squidpdf.core.types import PlacedLetter, Rect, TextPiece

_LEVEL = (1.0, 0.0)

type LettersIn = Callable[[list[Rect]], list[list[PlacedLetter]]]


def cut_at_drawings(
    lines: list[list[TextPiece]], *, drawn: list[Rect], letters_in: LettersIn
) -> list[list[TextPiece]]:
    """Letters are read only for the pieces with a drawing's edge inside them."""
    edges = {id(piece): _edges_in(piece, drawn) for line in lines for piece in line}
    marked = [piece for line in lines for piece in line if edges[id(piece)]]
    if not marked:
        return lines
    letters = dict(
        zip(map(id, marked), letters_in([piece.box for piece in marked]), strict=True)
    )
    return [_pieces_of(line, edges, letters) for line in lines]


def _pieces_of(
    line: list[TextPiece], edges: dict[int, list[float]], letters: dict[int, list[PlacedLetter]]
) -> list[TextPiece]:
    pieces: list[TextPiece] = []
    for piece in line:
        pieces += _cut(piece, edges[id(piece)], letters.get(id(piece), []))
    return pieces


def _edges_in(piece: TextPiece, drawn: list[Rect]) -> list[float]:
    if piece.direction != _LEVEL:
        return []
    band = piece.box
    edges = [edge for box in drawn for edge in _edges_of(box, band)]
    return [edge for edge in edges if band.x0 < edge < band.x1]


def _edges_of(box: Rect, band: Rect) -> list[float]:
    """Where an underline, strike or marker starts and ends, or a thin upright wall stands."""
    down = min(box.y1, band.y1) - max(box.y0, band.y0)
    if box.width <= constants.RULE_MAX_WIDTH_PT < box.height:
        return [(box.x0 + box.x1) / 2] if down > band.height / 2 else []
    # Taller than that, it is a background or a stamp, not a mark on its words.
    mark = box.height <= band.height * constants.DECORATION_HEIGHT_RATIO
    return [box.x0, box.x1] if mark and down > constants.ROOM_TOUCH_PT else []


def _cut(piece: TextPiece, edges: list[float], letters: list[PlacedLetter]) -> list[TextPiece]:
    """Each letter goes with the side of an edge that holds its middle; no word is cut."""
    if not edges or "".join(letter.letter for letter in letters) != piece.text:
        return [piece]
    middles = [(letter.box.x0 + letter.box.x1) / 2 for letter in letters]
    beside_a_space = {
        place
        for edge in edges
        for place in range(1, len(letters))
        if middles[place - 1] <= edge < middles[place]
        if " " in (letters[place - 1].letter, letters[place].letter)
    }
    starts = _with_words(sorted(beside_a_space), letters)
    if not starts:
        return [piece]
    bounds = [0, *starts, len(letters)]
    return [
        _part(piece, letters[first:past], first=first == 0, last=past == len(letters))
        for first, past in pairwise(bounds)
    ]


def _with_words(starts: list[int], letters: list[PlacedLetter]) -> list[int]:
    """Two edges about one space would leave it a piece of its own: the first alone cuts."""
    kept: list[int] = []
    for start in starts:
        if _has_words(letters[kept[-1] if kept else 0 : start]):
            kept.append(start)
    return kept if not kept or _has_words(letters[kept[-1] :]) else kept[:-1]


def _has_words(letters: list[PlacedLetter]) -> bool:
    return any(not letter.letter.isspace() for letter in letters)


def _part(piece: TextPiece, part: list[PlacedLetter], *, first: bool, last: bool) -> TextPiece:
    box = Rect(
        piece.box.x0 if first else part[0].box.x0,
        piece.box.y0,
        piece.box.x1 if last else part[-1].box.x1,
        piece.box.y1,
    )
    return replace(
        piece,
        text="".join(letter.letter for letter in part),
        box=box,
        origin=part[0].origin,
        between_runs=piece.between_runs and last,
        cut_before=not first,
    )
