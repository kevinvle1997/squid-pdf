"""Unmerged, find-and-replace misses most matches and a click can land on half a word."""

from __future__ import annotations

from bisect import bisect_left, bisect_right
from collections.abc import Iterable, Iterator
from functools import reduce
from typing import NamedTuple

import squidpdf.core.constants as constants
from squidpdf.core.types import (
    Fragment,
    Rect,
    Span,
    SpanIndex,
    TextPiece,
    index_of,
    same_font,
    span_id,
)

_POSITION_DP = 2


def build_index(
    pages: Iterable[list[list[TextPiece]]], *, drawn: Iterable[list[Rect]]
) -> SpanIndex:
    written = list(_each_group(pages, drawn))
    return index_of(
        _span_from(page, group, ordinal=ordinal)
        for ordinal, (page, group) in enumerate(written)
    )


class _Walls(NamedTuple):
    boxes: list[Rect]
    lefts: list[float]


def _walls_in(drawn: list[Rect]) -> _Walls:
    """Thin and upright: a cell's border, whether it is stroked or a filled bar."""
    thin = [box for box in drawn if box.width <= constants.RULE_MAX_WIDTH_PT < box.height]
    boxes = sorted(thin, key=lambda box: box.x0)
    return _Walls(boxes, [box.x0 for box in boxes])


def _stands_between(start: float, end: float, *, band: Rect, walls: _Walls) -> bool:
    """A wall touching the stretch or inside it, as high as the text on most of its height."""
    slack = constants.LINE_EDGE_SLACK_PT
    first = bisect_left(walls.lefts, start - slack - constants.RULE_MAX_WIDTH_PT)
    past = bisect_right(walls.lefts, end + slack)
    return any(
        wall.x1 >= start - slack and _crosses(wall, band) for wall in walls.boxes[first:past]
    )


def _crosses(wall: Rect, band: Rect) -> bool:
    return min(wall.y1, band.y1) - max(wall.y0, band.y0) > band.height / 2


def _each_group(
    pages: Iterable[list[list[TextPiece]]], drawn: Iterable[list[Rect]]
) -> Iterator[tuple[int, list[TextPiece]]]:
    for page, (lines, boxes) in enumerate(zip(pages, drawn, strict=True)):
        walls = _walls_in(boxes)
        for line in lines:
            kept = [piece for piece in line if not _is_wide_gap(piece, walls)]
            groups = _merge(kept, walls)
            worded = [index for index, group in enumerate(groups) if _text_in(group).strip()]
            for index, group in enumerate(groups):
                # A space in a font of its own, as Chrome writes them, is kept between words.
                if worded and worded[0] <= index <= worded[-1]:
                    yield page, group


def _is_wide_gap(piece: TextPiece, walls: _Walls) -> bool:
    """No glyph draws it: left in, it would join a table's cells as one text."""
    if not piece.between_runs:
        return False
    walled = _stands_between(piece.box.x0, piece.box.x1, band=piece.box, walls=walls)
    return walled or piece.box.width > piece.size_along * constants.GAP_RATIO


def _text_in(group: list[TextPiece]) -> str:
    return "".join(piece.text for piece in group)


def _merge(pieces: list[TextPiece], walls: _Walls) -> list[list[TextPiece]]:
    if not pieces:
        return []
    groups = [[pieces[0]]]
    for piece in pieces[1:]:
        current_group = groups[-1]
        last_piece = current_group[-1]
        if _continues(last_piece, piece, walls):
            current_group.append(piece)
        else:
            groups.append([piece])
    return groups


def _continues(previous: TextPiece, piece: TextPiece, walls: _Walls) -> bool:
    if piece.cut_before:
        return False
    if not same_font(previous, piece):
        return False
    if abs(previous.size - piece.size) > constants.SIZE_EPS:
        return False
    # A span is redrawn at one scaling.
    if previous.horizontal_scale != piece.horizontal_scale:
        return False
    # Another colour or opacity: a span is redrawn in one.
    if previous.color != piece.color or previous.opacity != piece.opacity:
        return False
    _x, previous_y = previous.origin
    _x, y = piece.origin
    if abs(previous_y - y) > constants.BASELINE_EPS:
        return False
    gap = piece.box.x0 - previous.box.x1
    if not constants.KERNING_PT <= gap <= piece.size_along * constants.GAP_RATIO:
        return False
    band = Rect.union(previous.box, piece.box)
    return not _stands_between(previous.box.x1, piece.box.x0, band=band, walls=walls)


def _span_from(page: int, group: list[TextPiece], ordinal: int) -> Span:
    text = _text_in(group)
    fragments = tuple(
        Fragment(text=piece.text, bbox=_round_box(piece.box), origin=_round_point(piece.origin))
        for piece in group
    )
    bbox = reduce(Rect.union, (fragment.bbox for fragment in fragments))
    first = group[0]
    return Span(
        id=span_id(page, bbox, font=first.font, text=text, ordinal=ordinal),
        page=page,
        text=text,
        font=first.font,
        font_object=first.font_object,
        size=round(first.size, _POSITION_DP),
        color=first.color,
        opacity=first.opacity,
        bbox=bbox,
        origin=fragments[0].origin,
        fragments=fragments,
        direction=first.direction,
        horizontal_scale=first.horizontal_scale,
    )


def _round_box(box: Rect) -> Rect:
    dp = _POSITION_DP
    return Rect(round(box.x0, dp), round(box.y0, dp), round(box.x1, dp), round(box.y1, dp))


def _round_point(point: tuple[float, float]) -> tuple[float, float]:
    x, y = point
    return (round(x, _POSITION_DP), round(y, _POSITION_DP))
