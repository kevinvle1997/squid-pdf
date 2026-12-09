"""Erasing a span rewrites its page, which can move text no edit touched, or drop it."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

from squidpdf.core import DrawnGlyph, Engine, Message, Param, Span
from squidpdf.editing.apply import Step, redacted_by, replaced_by
from squidpdf.editing.errors import ReplaceMoved
from squidpdf.editing.types import Notice, SpanNotice


@dataclass(frozen=True, slots=True, eq=False)
class UntouchedTextController:
    """One edit list's replaces: where each page draws what they don't erase, checked after."""

    replaced: dict[int, list[Span]]  # the spans each page's replaces erase, in edit order
    kept: dict[int, list[DrawnGlyph]]  # each of those pages' letters outside them

    def said(self, engine: Engine) -> list[Notice]:
        """At render, while the user can still undo it: export refuses it."""
        return [
            SpanNotice(span.id, Message("replace_moved_other_text", _where(span)))
            for page in self._moved_on(engine)
            for span in self.replaced[page]
        ]

    def check(self, engine: Engine) -> None:
        """Before a page turns or is left out: each is read by its number in the original."""
        moved = self._moved_on(engine)
        if moved:
            first = self.replaced[moved[0]][0]
            raise ReplaceMoved(first.text, first.page + 1)

    def _moved_on(self, engine: Engine) -> list[int]:
        return [
            page for page, kept in self.kept.items() if engine.redaction.gone_from(page, kept)
        ]


def untouched_text_of(engine: Engine, steps: Sequence[Step]) -> UntouchedTextController:
    """Call it before the steps run: it reads the page as it was."""
    # A redaction may move the rest of its line: its own check reads that page for what moved.
    redacted = {each.span.page for each in redacted_by(steps)}
    replaced: dict[int, list[Span]] = {}
    for span in replaced_by(steps):
        if span.page not in redacted:
            replaced.setdefault(span.page, []).append(span)
    return UntouchedTextController(
        replaced,
        kept={
            page: engine.redaction.kept_outside(page, [span.bbox for span in spans])
            for page, spans in replaced.items()
        },
    )


def _where(span: Span) -> dict[str, Param]:
    return {"text": span.text, "page": span.page + 1}
