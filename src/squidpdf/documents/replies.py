from __future__ import annotations

from datetime import UTC, datetime
from typing import cast, get_type_hints

import orjson
import xxhash

from squidpdf.core import (
    APPROXIMATE_REASONS,
    CONDENSE_LIMIT,
    OPTION_KEYS,
    ROOM_SLACK_PT,
    SHRINK_FLOOR,
    TOLERANCE_PT,
    Message,
    words,
)
from squidpdf.documents import constants
from squidpdf.documents.types import (
    AnalysisFacts,
    CountedSentence,
    Document,
    DocumentNoticeInfo,
    FitRules,
    FontFacts,
    FontInfo,
    KeptAnalysis,
    Sentences,
)

_NO_SPANS = b"[]"
# Every other field of `Sentences` is the one sentence its own key names.
_GATHERED = frozenset({"options", "approximate", "characters"})
_SENTENCE_KINDS = get_type_hints(Sentences)


def document_json(
    doc_id: str, *, expires_at: float, kept: KeptAnalysis, language: str
) -> bytes:
    """The spans go out as kept, never read: on a long document they're nearly all of it."""
    facts: AnalysisFacts = orjson.loads(kept.facts)
    body: Document = {
        "build": facts["build"],
        "pages": facts["pages"],
        "spans": [],
        "fonts": [_font_info(font, language) for font in facts["fonts"]],
        "lines": facts["lines"],
        "signed": facts["signed"],
        "id": doc_id,
        "expires_at": time_of(expires_at),
        "fit": _fit_rules(),
        "sentences": _sentences_in(language),
        "notices": _notices_in(
            has_text=kept.spans != _NO_SPANS,
            active_content_dropped=facts["active_content_dropped"],
            plain_xmp_dropped=facts["plain_xmp_dropped"],
            signed=facts["signed"],
            language=language,
        ),
    }
    return orjson.dumps({**body, "spans": orjson.Fragment(kept.spans)})


def reply_digest(language: str) -> str:
    """A deploy changing any of them, with no new build, is a new body."""
    rules = orjson.dumps([constants.REPLY_VERSION, _fit_rules()])
    catalog = orjson.dumps([language, words.catalog(language)])
    return xxhash.xxh3_64_hexdigest(rules + catalog)


def time_of(epoch_seconds: float) -> str:
    return datetime.fromtimestamp(epoch_seconds, UTC).isoformat()


def _fit_rules() -> FitRules:
    return {
        "tolerance_pt": TOLERANCE_PT,
        "room_slack_pt": ROOM_SLACK_PT,
        "condense_limit": CONDENSE_LIMIT,
        "shrink_floor": SHRINK_FLOOR,
    }


def _font_info(font: FontFacts, language: str) -> FontInfo:
    why = None if font["why"] is None else Message.from_info(font["why"])
    return {
        "font_object": font["font_object"],
        "name": font["name"],
        "shown_name": font["shown_name"],
        "substitute": font["substitute"],
        "why": None if why is None else words.render(why, language),
        "why_code": None if why is None else why.key,
        "why_params": {} if why is None else why.params,
        "same_widths": font["same_widths"],
        "look_alike": font["look_alike"],
        "attached": font["attached"],
        "glyphs": font["glyphs"],
    }


def _sentences_in(language: str) -> Sentences:
    each = {
        key: _counted_in(key, language)
        if kind is CountedSentence
        else words.sentence(key, language)
        for key, kind in _SENTENCE_KINDS.items()
        if key not in _GATHERED
    }
    gathered = {
        "options": {
            name: {
                "label": words.sentence(keys.label, language),
                "detail": words.sentence(keys.detail, language),
            }
            for name, keys in OPTION_KEYS.items()
        },
        "approximate": {
            reason: words.sentence(reason, language) for reason in APPROXIMATE_REASONS
        },
        "characters": words.character_names(language),
    }
    return cast(Sentences, each | gathered)


def _counted_in(key: str, language: str) -> CountedSentence:
    forms = words.forms(key, language)
    return {"one": forms["one"], "other": forms["other"]}


def _notices_in(
    *,
    has_text: bool,
    active_content_dropped: bool,
    plain_xmp_dropped: bool,
    signed: bool,
    language: str,
) -> list[DocumentNoticeInfo]:
    said: list[Message] = []
    if not has_text:
        said.append(Message("no_text"))
    if active_content_dropped:
        said.append(Message("active_content_dropped"))
    if plain_xmp_dropped:
        said.append(Message("plain_xmp_dropped"))
    if signed:
        said.append(Message("signed_file"))
    return [{"type": message.key, **words.said(message, language)} for message in said]
