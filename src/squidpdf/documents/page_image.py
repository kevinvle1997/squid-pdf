from __future__ import annotations

import asyncio
import math
from dataclasses import dataclass
from functools import partial
from pathlib import Path

from squidpdf.core import Page, Reply, Workers
from squidpdf.documents import constants, store
from squidpdf.documents.errors import NoSuchPage, is_page
from squidpdf.documents.store import DocumentStore
from squidpdf.documents.types import Loaded


@dataclass(frozen=True, slots=True, eq=False)
class PageController:
    workers: Workers
    documents: DocumentStore

    async def page(self, doc: Loaded, *, page: int, scale: int) -> Reply[bytes]:
        drawn_at = await _scale_asked(doc, page=page, scale=scale)
        png = await self._enqueue_draw_page(doc.folder, page=page, scale=drawn_at)
        return Reply(png, {"Cache-Control": constants.DOCUMENT_CACHE})

    async def quick_page(self, doc: Loaded, *, page: int, scale: int) -> Reply[bytes]:
        """A JPEG, lossy, for the moment before the exact PNG lands on a page of pictures."""
        drawn_at = await _scale_asked(doc, page=page, scale=scale)
        jpeg = await self._enqueue_draw_quick_page(doc.folder, page=page, scale=drawn_at)
        return Reply(jpeg, {"Cache-Control": constants.DOCUMENT_CACHE})

    async def _enqueue_draw_page(self, folder: Path, *, page: int, scale: float) -> bytes:
        task = partial(_draw_page, self.documents, folder, page=page, scale=scale)
        return await self.workers.run(constants.PAGE_IMAGE_TIMEOUT_S, task)

    async def _enqueue_draw_quick_page(self, folder: Path, *, page: int, scale: float) -> bytes:
        task = partial(_draw_quick_page, self.documents, folder, page=page, scale=scale)
        return await self.workers.run(constants.PAGE_IMAGE_TIMEOUT_S, task)


async def _scale_asked(doc: Loaded, *, page: int, scale: int) -> float:
    pages = await asyncio.to_thread(store.load_pages, doc.folder)
    if not is_page(page, len(pages)):
        raise NoSuchPage()
    return page_scale(pages[page], scale)


def _draw_page(documents: DocumentStore, folder: Path, *, page: int, scale: float) -> bytes:
    with documents.open_original(folder) as engine:
        return engine.page_image(page, scale)


def _draw_quick_page(
    documents: DocumentStore, folder: Path, *, page: int, scale: float
) -> bytes:
    with documents.open_original(folder) as engine:
        return engine.page_jpeg(page, scale)


def page_scale(page: Page, scale: int) -> float:
    """MuPDF rounds each side up a pixel: solves (width s + 1)(height s + 1) = limit for s."""
    width, height = page.width, page.height
    area, rim = width * height, width + height
    most_pixels = constants.MAX_IMAGE_PIXELS - 1
    largest = (math.sqrt(rim**2 + 4 * area * most_pixels) - rim) / (2 * area)
    return min(scale, largest)
