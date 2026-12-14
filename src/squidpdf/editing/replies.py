from __future__ import annotations

from typing import assert_never

from squidpdf.core import COPY_PLACES, Message, Param, reason_of, words
from squidpdf.documents.types import ApproximateInfo
from squidpdf.editing.fit import FitReport, Verdict
from squidpdf.editing.types import (
    FileNotice,
    FitInfo,
    InsertNotice,
    Notice,
    NoticeInfo,
    Redaction,
    RedactionInfo,
    Skipped,
    SkippedInfo,
    SpanNotice,
)


def fit_info(fit: FitReport, verdict: Verdict, language: str) -> FitInfo:
    parts = fit.describe()
    substituted = verdict.fidelity == "substitute"
    return {
        "delta_pt": fit.delta_pt,
        "missing": fit.missing,
        "left_out": fit.left_out,
        "options": [option.name for option in fit.options],
        "strategy": fit.strategy,
        "message": words.render_all(parts, language),
        "message_parts": [part.as_info() for part in parts],
        "fidelity": verdict.fidelity,
        "why": _approximate_why(verdict),
        "substitute": verdict.substitute.face.name if substituted else None,
        "same_widths": substituted and verdict.substitute.same_widths,
    }


def _approximate_why(verdict: Verdict) -> ApproximateInfo | None:
    if verdict.why is None:
        return None
    return {"code": reason_of(verdict.why), "params": verdict.why.params}


def redaction_info(redaction: Redaction, language: str) -> RedactionInfo:
    return {
        "verified": redaction.verified,
        "hidden_copies": redaction.hidden_copies,
        "message": words.render_sentences(_said_of(redaction, language), language),
        "runs": [
            {
                "range": [asked.start, asked.stop],
                "box": {"x0": box.x0, "y0": box.y0, "x1": box.x1, "y1": box.y1},
            }
            for asked, box in redaction.runs
        ],
    }


def _said_of(redaction: Redaction, language: str) -> list[Message]:
    if not redaction.verified:
        return [why_unredacted(redaction)]
    said = rest_of_line_said(redaction)
    copy_places = [place for place in redaction.hidden_copies if place in COPY_PLACES]
    named = [words.sentence(f"place_{place}", language) for place in copy_places]
    if named:
        said.append(Message("hidden_copies", {"places": named}))
    if "signatures" in redaction.hidden_copies:
        said.append(Message("signatures_removed"))
    return said


def rest_of_line_said(redaction: Redaction) -> list[Message]:
    rest = redaction.rest
    where: dict[str, Param] = {"text": redaction.words, "page": redaction.page + 1}
    if rest == "in_place":
        return []
    if rest == "moved":
        return [Message("rest_of_line_moved", where)]
    if rest == "removed":
        return [Message("rest_of_line_removed", where)]
    assert_never(rest)


def why_unredacted(redaction: Redaction) -> Message:
    if redaction.covered:
        return Message("covered_by_new_text")
    where: dict[str, Param] = {"text": redaction.words, "page": redaction.page + 1}
    if redaction.moved:
        return Message("moved_other_text", where)
    if redaction.took_other_text:
        return Message("took_other_text", where)
    if redaction.unchecked:
        return Message("not_checked", where)
    return Message("not_redacted", where)


def skipped_info(skipped: Skipped, language: str) -> SkippedInfo:
    return {
        "edit": skipped.position,
        "type": skipped.type,
        **words.said(skipped.detail, language),
    }


def notice_info(notice: Notice, language: str) -> NoticeInfo:
    said = words.said(notice.detail, language)
    if isinstance(notice, SpanNotice):
        return {
            "kind": "span",
            "span_id": notice.span_id,
            "edit_left_out": notice.edit_left_out,
            **said,
        }
    if isinstance(notice, InsertNotice):
        return {"kind": "insert", "edit": notice.position, **said}
    if isinstance(notice, FileNotice):
        return {"kind": "file", **said}
    assert_never(notice)
