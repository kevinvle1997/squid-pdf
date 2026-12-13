"""The only package that uses MuPDF's low-level API; everyday PyMuPDF calls stay in `mupdf`."""

from __future__ import annotations

from squidpdf.core.pdf.lowlevel.errors import (
    MUPDF_ERRORS as MUPDF_ERRORS,
    MUPDF_OWN_ERRORS as MUPDF_OWN_ERRORS,
    MUPDF_SYSTEM_ERRORS as MUPDF_SYSTEM_ERRORS,
    MUPDF_TOO_HEAVY as MUPDF_TOO_HEAVY,
)
from squidpdf.core.pdf.lowlevel.file import PdfFile as PdfFile, pdf_file as pdf_file
from squidpdf.core.pdf.lowlevel.objects import (
    PDF_NULL as PDF_NULL,
    PDF_REFERENCE as PDF_REFERENCE,
    object_number as object_number,
)
from squidpdf.core.pdf.lowlevel.page_glyphs import SPACE_OVER_A_GAP as SPACE_OVER_A_GAP
from squidpdf.core.pdf.lowlevel.pages import as_pymupdf_rect as as_pymupdf_rect
from squidpdf.core.pdf.lowlevel.redraw_places import (
    RedrawPlace as RedrawPlace,
    mark_name as mark_name,
)
