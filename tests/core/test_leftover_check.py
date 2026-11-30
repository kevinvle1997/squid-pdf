from __future__ import annotations

import pymupdf

from squidpdf.core import LineToDraw, new_text, open_pdf
from tests.helpers import assert_equal

_LABELLED = "Card A 4111"
_LABEL = "[REDACTED]"


def test_a_label_drawn_over_a_removal_is_not_its_text_left_behind(tmp_path):
    path, saved_path = str(tmp_path / "card.pdf"), str(tmp_path / "labelled.pdf")
    doc = pymupdf.open()
    doc.new_page().insert_text((72, 96), _LABELLED, fontname="helv", fontsize=12)
    doc.save(path)
    with open_pdf(path) as engine:
        [span] = list(engine.index())
        label = new_text(0, origin=span.origin, text=_LABEL, size=12, font="Carlito Regular")
        engine.remove([span], then_drawn=[LineToDraw(label, _LABEL)])
        engine.draw(label, _LABEL)
        engine.save(saved_path)

    with open_pdf(saved_path) as saved:
        left = saved.redaction.still_there([span])

    assert_equal(left, [], "spans with some of their text still in their box")
