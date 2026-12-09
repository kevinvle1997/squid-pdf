from __future__ import annotations

import pymupdf


def sanitizing_factory(
    sanitizing: pymupdf.mupdf.PdfSanitizeFilterOptions2,
) -> pymupdf.mupdf.PdfFilterFactory2:
    """As PyMuPDF makes its own: what MuPDF calls for a filter hands back ours."""
    mu = pymupdf.mupdf

    class Factory(pymupdf.mupdf.PdfFilterFactory2):
        def __init__(self) -> None:
            super().__init__()
            self.use_virtual_filter()

        def filter(  # noqa: PLR0917 (MuPDF's callback)
            self,
            _ctx: object,
            doc: object,
            chain: object,
            struct_parents: int,
            transform: object,
            options: object,
        ) -> object:
            return mu.ll_pdf_new_sanitize_filter(
                doc, chain, struct_parents, transform, options, sanitizing.internal()
            )

    return Factory()
