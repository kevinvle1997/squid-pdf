from __future__ import annotations

from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass

import pymupdf

from squidpdf.core.pdf.lowlevel.objects import (
    PDF_NULL,
    TAGGED_OBJECT,
    bytes_of,
    each_reached,
    each_tag,
    has_subtype,
    items_of,
    pdf_of,
    text_of,
    values_of,
)
from squidpdf.core.pdf.lowlevel.pages import as_pymupdf_rect, to_pdf_matrix, unturned
from squidpdf.core.types import Rect


@dataclass(frozen=True, slots=True, eq=False)
class PageRedaction:
    doc: pymupdf.Document

    def redact(self, page: int, boxes: list[Rect]) -> None:
        """A mark the file holds stays unapplied: applying it isn't this edit's call."""
        mu = pymupdf.mupdf
        # MuPDF applies every mark on the page, so only ours may be there.
        with self._file_marks_aside(page):
            with unturned(self.doc, page) as pdf_page:
                # MuPDF's own calls, as PyMuPDF's read every mark on the page again per box.
                for box in boxes:
                    mark = mu.pdf_create_annot(pdf_page, mu.PDF_ANNOT_REDACT)
                    mu.pdf_set_annot_rect(mark, mu.FzRect(box.x0, box.y0, box.x1, box.y1))
            options = mu.PdfRedactOptions()
            options.black_boxes = 0
            options.text = mu.PDF_REDACT_TEXT_REMOVE
            options.image_method = mu.PDF_REDACT_IMAGE_NONE
            options.line_art = mu.PDF_REDACT_LINE_ART_NONE
            mu.pdf_redact_page(pdf_of(self.doc), pdf_page, options)

    @contextmanager
    def _file_marks_aside(self, page: int) -> Iterator[None]:
        mu = pymupdf.mupdf
        listed = _listed_annotations(self.doc, page)
        marks = [
            place
            for place, annotation in enumerate(items_of(listed))
            if has_subtype(annotation, mu.PDF_ENUM_NAME_Redact)
        ]
        if not marks:
            yield
            return
        before = mu.pdf_copy_array(listed)
        # From the end, so each deletion leaves the places still to read where they were.
        for place in reversed(marks):
            mu.pdf_array_delete(listed, place)
        _sync_annotations(self.doc, page)
        try:
            yield
        finally:
            _put_back(_listed_annotations(self.doc, page), before, mu.PDF_ENUM_NAME_Redact)
            _sync_annotations(self.doc, page)

    @contextmanager
    def links_kept(self, page: int) -> Iterator[None]:
        """The same object, so a link keeps all it does, even what PyMuPDF can't describe."""
        mu = pymupdf.mupdf
        listed = _listed_annotations(self.doc, page)
        if not mu.pdf_is_array(listed):
            yield
            return
        before = mu.pdf_copy_array(listed)
        try:
            yield
        finally:
            _put_back(_listed_annotations(self.doc, page), before, mu.PDF_ENUM_NAME_Link)
            _sync_links(self.doc, page)

    def drop_links(
        self, page: int, boxes: list[Rect], *, holding: Callable[[str], bool] | None = None
    ) -> None:
        """From Annots: PyMuPDF's links leave out what MuPDF can't follow, as a script."""
        mu = pymupdf.mupdf
        listed = _listed_annotations(self.doc, page)
        boxes_shown = list(map(as_pymupdf_rect, boxes))
        dropped: set[int] = set()
        for link in _links_on(self.doc, page):
            over = any(link.area.intersects(box) for box in boxes_shown)
            action = mu.pdf_dict_get(link.annotation, mu.PDF_ENUM_NAME_A)
            held = holding is None or any(map(holding, texts_of_action(action)))
            if over and held:
                dropped.add(mu.pdf_to_num(link.annotation))
                mu.pdf_array_delete(listed, link.place)
        self._take_out_of_file(dropped)
        _sync_links(self.doc, page)

    def _take_out_of_file(self, links: set[int]) -> None:
        """Off its page a link stays in the file, its words with it, while anything names it."""
        # Written in Annots itself, a link has no number, and went with its place there.
        numbered = links - {0}
        if not numbered:
            return
        for tag in each_tag(self.doc):
            _unname(tag, numbered)
        # Emptied too: whatever else names it then reaches nothing.
        for number in numbered:
            self.doc.update_object(number, PDF_NULL)

    def drop_thumbnail(self, page: int) -> None:
        mu = pymupdf.mupdf
        mu.pdf_dict_del(mu.pdf_lookup_page_obj(pdf_of(self.doc), page), mu.PDF_ENUM_NAME_Thumb)

    def drop_private_data(self, page: int) -> None:
        mu = pymupdf.mupdf
        page_obj = mu.pdf_lookup_page_obj(pdf_of(self.doc), page)
        mu.pdf_dict_del(page_obj, mu.PDF_ENUM_NAME_PieceInfo)

    def link_boxes(self, page: int) -> list[Rect]:
        areas = [link.area for link in _links_on(self.doc, page)]
        return [Rect(area.x0, area.y0, area.x1, area.y1) for area in areas]


@dataclass(frozen=True, slots=True, eq=False)
class _Link:
    place: int
    annotation: pymupdf.mupdf.PdfObj
    area: pymupdf.Rect


def _links_on(doc: pymupdf.Document, page: int) -> Iterator[_Link]:
    mu = pymupdf.mupdf
    listed = _listed_annotations(doc, page)
    to_page = ~to_pdf_matrix(doc, page)
    for place in reversed(range(mu.pdf_array_len(listed))):
        annotation = mu.pdf_array_get(listed, place)
        if not has_subtype(annotation, mu.PDF_ENUM_NAME_Link):
            continue
        rect = mu.pdf_to_rect(mu.pdf_dict_get(annotation, mu.PDF_ENUM_NAME_Rect))
        yield _Link(
            place, annotation, pymupdf.Rect(rect.x0, rect.y0, rect.x1, rect.y1) * to_page
        )


def _unname(tag: pymupdf.mupdf.PdfObj, links: set[int]) -> None:
    """A tag names a link as its one kid or among them; its other kids stay as they were."""
    mu = pymupdf.mupdf
    kids = mu.pdf_dict_get(tag, mu.PDF_ENUM_NAME_K)
    if _names_one_of(kids, links):
        mu.pdf_dict_del(tag, mu.PDF_ENUM_NAME_K)
        return
    # From the end, so each deletion leaves the places still to read where they were.
    for place in reversed(range(mu.pdf_array_len(kids))):
        if _names_one_of(mu.pdf_array_get(kids, place), links):
            mu.pdf_array_delete(kids, place)


def _names_one_of(kid: pymupdf.mupdf.PdfObj, links: set[int]) -> bool:
    mu = pymupdf.mupdf
    named = mu.pdf_dict_gets(kid, TAGGED_OBJECT)
    return bool(mu.pdf_is_indirect(named)) and mu.pdf_to_num(named) in links


def texts_of_action(first: pymupdf.mupdf.PdfObj) -> list[str]:
    """What a link's action and each one after it (Next) say: an address, a file's name."""
    mu = pymupdf.mupdf
    texts: list[str] = []
    for action in each_reached(first, ("Next",)):
        for value in values_of(action):
            held = values_of(value) if mu.pdf_is_dict(value) else [value]
            texts += [
                _text_held(item)
                for item in held
                if mu.pdf_is_string(item) or mu.pdf_is_stream(item)
            ]
    return texts


def _text_held(item: pymupdf.mupdf.PdfObj) -> str:
    if pymupdf.mupdf.pdf_is_string(item):
        return text_of(item)
    return bytes_of(item).decode("latin-1")


def _listed_annotations(doc: pymupdf.Document, page: int) -> pymupdf.mupdf.PdfObj:
    mu = pymupdf.mupdf
    page_obj = mu.pdf_lookup_page_obj(pdf_of(doc), page)
    return mu.pdf_dict_get(page_obj, mu.PDF_ENUM_NAME_Annots)


def _put_back(
    listed: pymupdf.mupdf.PdfObj, before: pymupdf.mupdf.PdfObj, kind: pymupdf.mupdf.PdfObj
) -> None:
    """Only deletions happened since `before`, so what's left keeps its order."""
    mu = pymupdf.mupdf
    place = 0
    for annotation in items_of(before):
        if mu.pdf_array_find(listed, annotation) >= 0:
            place += 1
            continue
        if not has_subtype(annotation, kind):
            continue
        mu.pdf_array_insert(listed, annotation, place)
        place += 1


def _sync_links(doc: pymupdf.Document, page: int) -> None:
    """Have MuPDF read the page's links again: it keeps a list of its own, read once."""
    pdf_page = pymupdf.mupdf.pdf_page_from_fz_page(doc[page].this)
    pymupdf.mupdf.pdf_sync_links(pdf_page)


def _sync_annotations(doc: pymupdf.Document, page: int) -> None:
    pdf_page = pymupdf.mupdf.pdf_page_from_fz_page(doc[page].this)
    pymupdf.mupdf.pdf_sync_annots(pdf_page)
