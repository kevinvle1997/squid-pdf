from __future__ import annotations

import math
import os
import shutil
import time
from collections.abc import Callable
from dataclasses import dataclass, replace
from datetime import datetime
from functools import partial
from pathlib import Path

import pymupdf
import pytest

from squidpdf.api import constants as limits
from squidpdf.api.pool import WorkerPool
from squidpdf.core import BUILD, words, write_dense
from squidpdf.core.fonts.catalog import FACES
from squidpdf.documents import analyse, constants, read, replies, store
from squidpdf.documents.constants import MAX_IMAGE_PIXELS
from squidpdf.documents.disk import _UploadsUnderWay  # noqa: PLC2701 (a holder's forget test needs a fresh one)
from squidpdf.documents.errors import Gone
from squidpdf.documents.store import FOLDER_STORE
from squidpdf.editing.constants import FONT_LIST_CACHE
from tests.api.conftest import NOT_A_PDF, InProcess, upload
from tests.conftest import POPPINS, log_lines, with_hidden_copies
from tests.helpers import (
    assert_at_least,
    assert_at_most,
    assert_equal,
    assert_every_field_filled,
    assert_not_in,
    assert_problem,
    assert_true,
)

_HUGE_PT = 3000  # a page side past the pixel limit at every scale above 1
_GITHUB_S = 0.3  # about as long as a download takes, so two at once would overlap
_PHOTO_PX = 300


def _kept() -> int:
    return len(os.listdir(store.root()))


def _dense_contract(folder: Path) -> bytes:
    path = folder / "contract.pdf"
    write_dense(str(path), pages=3)
    return path.read_bytes()


@dataclass(slots=True)
class _CountingPool:
    pool: WorkerPool
    sent: int = 0
    at_work: int = 0
    most_at_work: int = 0
    # Shared out as on a host with this many, whatever this one's cores: its pool runs them.
    worker_count: int = 3

    async def run[T](self, timeout: float, task: Callable[[], T]) -> T:
        self.sent += 1
        self.at_work += 1
        self.most_at_work = max(self.most_at_work, self.at_work)
        try:
            return await self.pool.run(timeout, task)
        finally:
            self.at_work -= 1

    async def close(self) -> None:
        await self.pool.close()


def _as_any_upload_says(doc: dict) -> dict:
    return {key: value for key, value in doc.items() if key not in ("id", "expires_at")}


def test_an_upload_judged_a_share_of_its_pages_a_worker_says_what_one_worker_would(
    app, mine, monkeypatch, tmp_path
):
    body = _dense_contract(tmp_path)
    counting = _CountingPool(app.state.pool)
    monkeypatch.setattr(app.state, "pool", counting)
    on_one_worker = upload(mine, body).json()
    short = counting.sent
    monkeypatch.setattr(constants, "SPANS_PER_SHARE", 1)

    shared = upload(mine, body).json()

    assert_equal(short, 1, "jobs sent for a short document")
    assert_at_least(counting.sent - short, 3, "jobs sent shared out: the index, two shares")
    said = _as_any_upload_says(shared)
    assert_equal(said, _as_any_upload_says(on_one_worker), "the document, a share a worker")


def _poppins_noting(url: str, *, log: Path) -> bytes:
    """Noted in a file: it downloads in a worker, where a list of the test's never reaches."""
    with log.open("a") as noted:
        noted.write(f"{url}\n")
    time.sleep(_GITHUB_S)
    return POPPINS.read_bytes()


def _lines_in(log: Path) -> list[str]:
    return log.read_text().splitlines() if log.exists() else []


def _pages_each_with_own_copy(one_page: str, *, pages: int) -> bytes:
    """As a merged file's are: each page its own subset of a font Google lends the rest of."""
    doc = pymupdf.open()
    for _ in range(pages):
        doc.insert_pdf(pymupdf.open(one_page))
    return doc.tobytes()


def test_a_long_upload_shared_out_stands_in_line_once_and_fetches_each_font_once(
    own_app, poppins_subset, monkeypatch, tmp_path
):
    body = _pages_each_with_own_copy(poppins_subset, pages=3)
    downloads = tmp_path / "downloads"
    documents = replace(FOLDER_STORE, google_download=partial(_poppins_noting, log=downloads))
    monkeypatch.setattr(constants, "SPANS_PER_SHARE", 1)
    with own_app.started(WORKERS=3, JOBS_AT_WORK=2, JOBS_WAITING=0) as server:
        monkeypatch.setattr(own_app.app.state, "documents", documents)
        counting = _CountingPool(own_app.app.state.pool)
        monkeypatch.setattr(own_app.app.state, "pool", counting)
        shared = upload(server, body)
        fetched_for_shares = _lines_in(downloads)
        downloads.unlink(missing_ok=True)
        shutil.rmtree(store.root() / "fonts", ignore_errors=True)
        monkeypatch.setattr(constants, "SPANS_PER_SHARE", 1_000)
        on_one_worker = upload(server, body)

    assert_equal(shared.status_code, 201, "an upload's status, a share past its line")
    assert_at_least(counting.sent - 1, 3, "jobs sent shared out: the index, two shares")
    assert_equal(counting.most_at_work, 2, "jobs at work at once: its address's turns")
    fetched_for_one = _lines_in(downloads)
    assert_equal(len(fetched_for_shares), 1, "downloads for its shares, cache cold")
    assert_equal(fetched_for_shares, fetched_for_one, "downloads for one worker, cache cold")
    said = _as_any_upload_says(shared.json())
    assert_equal(said, _as_any_upload_says(on_one_worker.json()), "the document, shared out")


def _pages_in_whole_poppins(pages: int) -> bytes:
    """Poppins embedded whole, a font Google lists: no letter is missing, so none is lent."""
    doc = pymupdf.open()
    for page_number in range(pages):
        page = doc.new_page()
        page.insert_font(fontname="own", fontbuffer=POPPINS.read_bytes())
        page.insert_text((72, 96), f"Page {page_number} of a contract", fontname="own")
    return doc.tobytes()


def test_a_long_upload_shared_out_downloads_no_copy_of_a_font_that_lacks_no_letter(
    own_app, monkeypatch, tmp_path
):
    downloads = tmp_path / "downloads"
    documents = replace(FOLDER_STORE, google_download=partial(_poppins_noting, log=downloads))
    monkeypatch.setattr(constants, "SPANS_PER_SHARE", 1)
    with own_app.started() as server:
        monkeypatch.setattr(own_app.app.state, "documents", documents)
        counting = _CountingPool(own_app.app.state.pool)
        monkeypatch.setattr(own_app.app.state, "pool", counting)
        said = upload(server, _pages_in_whole_poppins(pages=3))

    assert_equal(said.status_code, 201, "an upload's status")
    assert_at_least(counting.sent - 1, 3, "jobs sent shared out: the index, two shares")
    assert_equal(_lines_in(downloads), [], "downloads, cache cold")


def _no_field_signed(kept: dict[str, str]) -> bytes:
    doc = pymupdf.open(stream=with_hidden_copies([]))
    for key, value in kept.items():
        doc.xref_set_key(doc.pdf_catalog(), key, value)
    return doc.tobytes()


@pytest.mark.parametrize(
    ("sent", "signed"),
    [
        pytest.param(lambda: with_hidden_copies(["signature"]), True, id="a signature"),
        pytest.param(lambda: _no_field_signed({"DSS": "<<>>"}), False, id="what one keeps"),
    ],
)
def test_only_a_signature_makes_a_file_signed_and_it_says_so_as_it_opens(mine, sent, signed):
    doc = upload(mine, sent()).json()

    assert_equal(doc["signed"], signed, "whether the document is signed")
    signed_file = {
        "type": "signed_file",
        "code": "signed_file",
        "params": {},
        "detail": words.sentence("signed_file"),
    }
    assert_equal(doc["notices"], [signed_file] if signed else [], "what it says as it opens")


def test_the_font_list_names_every_face_we_ship_and_keeps_for_good(mine, doc):
    response = mine.get("/api/fonts", params={"build": BUILD})
    assert_equal(response.headers["cache-control"], FONT_LIST_CACHE, "font list caching")
    listed = response.json()
    assert_equal(listed["build"], BUILD, "build")
    families = {family["family"]: family for family in listed["families"]}
    assert_equal(families["Carlito"]["same_widths_as"], ["Calibri"], "what Carlito matches")
    assert_equal(families["Caveat"]["category"], "handwriting", "Caveat's kind")
    faces = {face["name"]: face for family in families.values() for face in family["faces"]}
    assert_equal(set(faces), set(FACES), "every face an insert can ask for")
    assert_equal(faces["Carlito Bold"]["style"], "bold", "Carlito Bold's style")
    named = next(font for font in doc["fonts"] if font["substitute"] is not None)
    drawn_in = faces[named["look_alike"]]
    assert_equal(drawn_in["glyphs"], named["glyphs"], "the widths of a face a span is drawn in")

    old = mine.get("/api/fonts", params={"build": "an-older-build"})
    assert_equal(old.headers["cache-control"], "no-store", "caching under an old build")


def test_a_page_is_a_png_no_browser_stores(mine, doc):
    response = mine.get(
        f"/api/documents/{doc['id']}/pages/0", params={"scale": 2, "build": doc["build"]}
    )
    assert_equal(response.headers["content-type"], "image/png", "page media type")
    assert_equal(response.headers["cache-control"], "no-store", "page caching")
    pix = pymupdf.Pixmap(response.content)
    assert_equal((pix.width, pix.height), (595 * 2, 842 * 2), "pixels at scale 2")
    # No alpha: the page is white in both themes.
    assert_equal((pix.alpha, set(pix.pixel(0, 0))), (0, {255}), "alpha, and the margin's ink")

    params = {"scale": 2, "build": doc["build"]}
    assert_problem(
        mine.get(f"/api/documents/{doc['id']}/pages/9", params=params), "no_such_page", 422
    )


def _smooth_tones() -> pymupdf.Pixmap:
    """Waves of colour, as a photo's tones shade into each other: a JPEG keeps them small."""
    samples = b"".join(_tones_at(x, y) for y in range(_PHOTO_PX) for x in range(_PHOTO_PX))
    return pymupdf.Pixmap(pymupdf.csRGB, _PHOTO_PX, _PHOTO_PX, samples, False)


def _tones_at(x: int, y: int) -> bytes:
    return bytes(
        round(127 + 60 * math.sin(x / 17 + channel) + 60 * math.cos(y / 23 + 2 * channel))
        for channel in range(3)
    )


def _photo_logo_and_text() -> bytes:
    """A photo over most of page 1, a logo's corner of page 2, text alone, then a letter."""
    doc = pymupdf.open()
    photo = _smooth_tones()
    for box in (pymupdf.Rect(40, 40, 555, 700), pymupdf.Rect(40, 40, 140, 140)):
        page = doc.new_page()
        page.insert_image(box, pixmap=photo)
        page.insert_text((40, 780), "A caption under it.")
    doc.new_page().insert_text((40, 80), "A page of text alone.")
    letter = doc.new_page()
    letter.insert_image(letter.rect, pixmap=_flat_background())
    for line in range(50):
        letter.insert_text((50, 60 + 14 * line), f"Line {line} of a letter, in words.")
    return doc.tobytes()


def _flat_background() -> pymupdf.Pixmap:
    """One pale tone, stretched under a whole letter, as a letterhead or a design tool is."""
    background = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, 50, 50), False)
    background.clear_with(250)
    return background


def test_a_page_of_pictures_has_a_quick_jpeg_on_the_pngs_pixels(mine):
    doc = upload(mine, _photo_logo_and_text()).json()
    quick_images = [page["quick_image"] for page in doc["pages"]]
    assert_equal(quick_images, [True, False, False, False], "pages with a quick image")

    params = {"scale": 2, "build": doc["build"]}
    exact = mine.get(f"/api/documents/{doc['id']}/pages/0", params=params)
    quick = mine.get(f"/api/documents/{doc['id']}/pages/0/quick", params=params)
    assert_equal(quick.headers["content-type"], "image/jpeg", "quick media type")
    assert_equal(
        quick.headers["cache-control"], exact.headers["cache-control"], "kept as the PNG is"
    )
    quick_pix, exact_pix = pymupdf.Pixmap(quick.content), pymupdf.Pixmap(exact.content)
    assert_equal(
        (quick_pix.width, quick_pix.height),
        (exact_pix.width, exact_pix.height),
        "pixels, the PNG's: the swap moves nothing",
    )
    assert_at_most(len(quick.content), len(exact.content) // 2, "bytes, against the PNG's")


def test_a_page_past_the_pixel_limit_is_drawn_as_large_as_the_limit_allows(mine):
    page = pymupdf.open()
    page.new_page(width=_HUGE_PT, height=_HUGE_PT)
    doc = upload(mine, page.tobytes()).json()
    asked = max(limits.PAGE_SCALES)
    params = {"scale": asked, "build": doc["build"]}
    pix = pymupdf.Pixmap(mine.get(f"/api/documents/{doc['id']}/pages/0", params=params).content)
    assert_at_least(pix.width, 1, "pixels across")
    assert_at_most(pix.height, math.ceil(_HUGE_PT * asked), f"pixels down, at {asked} at most")
    assert_at_most(
        pix.width * pix.height, MAX_IMAGE_PIXELS, f"pixels in {pix.width}x{pix.height}"
    )


def test_deleting_it_leaves_nothing_behind(mine, doc):
    before = _kept()
    assert_equal(mine.delete(f"/api/documents/{doc['id']}").status_code, 204, "delete status")
    assert_problem(mine.get(f"/api/documents/{doc['id']}"), "not_found", 404)
    assert_equal(_kept(), before - 1, "documents on disk after a delete")


_AES_256 = 5  # pymupdf.PDF_ENCRYPT_AES_256, which its type stubs leave out


def _locked() -> bytes:
    doc = pymupdf.open()
    doc.new_page()
    return doc.tobytes(encryption=_AES_256, user_pw="user", owner_pw="owner")


def _written_out(objects: list[str]) -> bytes:
    out = bytearray(b"%PDF-1.7\n")
    offsets = []
    for number, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += f"{number} 0 obj\n{body}\nendobj\n".encode()
    index_at = len(out)
    out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode()
    out += b"".join(f"{offset:010d} 00000 n \n".encode() for offset in offsets)
    out += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\n".encode()
    out += f"startxref\n{index_at}\n%%EOF\n".encode()
    return bytes(out)


_CATALOG = "<< /Type /Catalog /Pages 2 0 R >>"
_PAGE = "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>"


@pytest.mark.parametrize(
    ("body", "problem", "status"),
    [
        (NOT_A_PDF, "not_a_pdf", 415),
        (_locked(), "encrypted", 422),
        (
            _written_out([_CATALOG, "<< /Type /Pages /Kids [2 0 R 3 0 R] /Count 2 >>", _PAGE]),
            "damaged",
            422,
        ),
    ],
    ids=[
        "text",
        "password-protected",
        "a page list inside itself",
    ],
)
def test_a_file_that_wont_open_is_refused_and_nothing_kept(mine, body, problem, status):
    before = _kept()
    assert_problem(upload(mine, body), problem, status)
    assert_equal(_kept(), before, "documents on disk after a refusal")


def test_an_upload_not_sent_as_a_pdf_is_refused_so_no_other_site_can_send_one(mine, pdf_bytes):
    before = _kept()
    form = {"content-type": "multipart/form-data; boundary=x"}
    response = mine.post("/api/documents", content=pdf_bytes, headers=form)
    assert_problem(response, "not_sent_as_pdf", 415)
    assert_equal(_kept(), before, "documents on disk after a refusal")


def test_a_file_over_the_limit_is_refused_while_it_streams(mine, pdf_bytes, monkeypatch):
    monkeypatch.setattr(constants, "MAX_FILE_BYTES", len(pdf_bytes) // 2)
    before = _kept()
    chunks = iter([pdf_bytes[:1024], pdf_bytes[1024:]])
    response = mine.post(
        "/api/documents", content=chunks, headers={"content-type": "application/pdf"}
    )
    assert_problem(response, "too_large", 413)
    said = words.sentence("too_large").format(mb=constants.MAX_FILE_MB)
    assert_equal(response.json()["detail"], said, "the refusal")
    assert_equal(_kept(), before, "documents on disk after a refusal")


def test_an_upload_holds_the_size_it_states_against_the_free_disk_floor(
    mine, pdf_bytes, monkeypatch
):
    disk = shutil.disk_usage(store.root())
    monkeypatch.setattr(constants, "MAX_FILE_BYTES", disk.total)
    monkeypatch.setattr(constants, "MIN_FREE_BYTES", disk.free - disk.total // 2)
    before = _kept()

    stated = upload(mine, pdf_bytes)
    unstated = mine.post(
        "/api/documents", content=iter([pdf_bytes]), headers={"content-type": "application/pdf"}
    )

    assert_equal(stated.status_code, 201, "an upload stating its size")
    assert_problem(unstated, "server_full", 503)
    assert_equal(_kept(), before + 1, "documents on disk, the refused one not among them")


def test_uploads_under_way_that_forget_equal_fresh_ones():
    under_way = _UploadsUnderWay()
    with under_way.holding(1024, free=constants.MIN_FREE_BYTES + 1024):
        assert_every_field_filled(under_way, _UploadsUnderWay(), "the record while one streams")
        under_way.forget()
        assert_equal(under_way, _UploadsUnderWay(), "the record once it forgot")


def test_a_read_says_when_the_document_now_expires_even_with_no_body(mine, doc):
    url = f"/api/documents/{doc['id']}"
    first = mine.get(url)
    again = mine.get(url, headers={"if-none-match": first.headers["etag"]})

    assert_equal(first.headers["content-type"], "application/json", "the body's type")
    assert_equal(again.status_code, 304, "status of a read the browser has already")
    assert_not_in("content-type", again.headers, "the type of a body a 304 doesn't have")
    expires = datetime.fromisoformat(again.headers["squid-expires-at"])
    uploaded = datetime.fromisoformat(doc["expires_at"])
    assert_at_least(expires.timestamp(), uploaded.timestamp(), "when it now expires")
    said_in_body = first.json()["expires_at"]
    assert_equal(first.headers["squid-expires-at"], said_in_body, "the header, beside the body")


def test_a_read_after_what_its_reply_is_made_of_changes_gets_a_new_body_not_a_304(
    mine, doc, monkeypatch
):
    url = f"/api/documents/{doc['id']}"
    first = mine.get(url)
    monkeypatch.setattr(replies, "TOLERANCE_PT", replies.TOLERANCE_PT / 2)
    again = mine.get(url, headers={"if-none-match": first.headers["etag"]})

    assert_equal(again.status_code, 200, "status of a read after the change")
    assert_equal(again.json()["fit"]["tolerance_pt"], replies.TOLERANCE_PT, "what it now sends")


def test_a_deploy_that_retires_the_analysis_works_it_out_again_over_its_index(
    app, mine, doc, monkeypatch, capsys
):
    monkeypatch.setattr(app.state, "pool", InProcess())
    monkeypatch.setattr(read, "BUILD", "a-later-build")
    monkeypatch.setattr(analyse, "BUILD", "a-later-build")
    folder = store.root() / doc["id"]
    [index_file] = folder.glob("*index.json")
    index_before = (index_file.read_bytes(), index_file.stat().st_mtime_ns)
    assert_equal(
        store.load_analysis_digest(folder, read.BUILD), None, "the analysis kept before"
    )

    reply = mine.get(f"/api/documents/{doc['id']}")

    assert_equal(reply.status_code, 200, "status of a read after the deploy")
    assert_equal(reply.json()["build"], read.BUILD, "the build it was worked out under")
    ids = [span["id"] for span in reply.json()["spans"]]
    assert_equal(ids, [span["id"] for span in doc["spans"]], "span ids across the deploy")
    index_after = (index_file.read_bytes(), index_file.stat().st_mtime_ns)
    assert_equal(index_after, index_before, "the index kept at upload, never written again")
    kept_again = store.load_analysis(folder, read.BUILD)
    assert_true(kept_again is not None, "the analysis, kept again under this build and format")
    mine.get(f"/api/documents/{doc['id']}")
    reads = log_lines(capsys.readouterr().out)[-2:]
    worked_out = ["reanalysed=1" in line.split() for line in reads]
    assert_equal(worked_out, [True, False], "which read worked the analysis out again")


class _NoWorkerAsked:
    async def run[T](self, _timeout: float, _task: Callable[[], T]) -> T:
        pytest.fail("a worker was asked about a document already gone")


def test_a_deploy_that_changes_how_spans_or_pages_are_kept_sends_open_documents_back(
    app, mine, doc, monkeypatch
):
    monkeypatch.setattr(app.state, "pool", _NoWorkerAsked())
    monkeypatch.setattr(constants, "DOCUMENT_FORMAT", constants.DOCUMENT_FORMAT + 1)
    with pytest.raises(Gone):
        store.require_index(store.root() / doc["id"])
    url = f"/api/documents/{doc['id']}"
    page_params = {"scale": 1, "build": doc["build"]}
    whole_page = {"edits": [], "regions": [{"page": 0}], "scale": 1}

    assert_problem(mine.get(f"{url}/pages/0", params=page_params), "not_found", 404)
    assert_problem(mine.get(url), "not_found", 404)
    assert_problem(mine.post(f"{url}/render", json=whole_page), "not_found", 404)
    assert_problem(mine.post(f"{url}/export", json={"edits": []}), "not_found", 404)
    assert_problem(mine.get(f"{url}/pages/0", params=page_params), "not_found", 404)


def test_an_upload_answers_exactly_what_a_read_does(mine, doc):
    read_reply = mine.get(f"/api/documents/{doc['id']}").json()
    assert_equal(
        read_reply | {"expires_at": doc["expires_at"]}, doc, "the upload beside a read"
    )
    assert_at_least(len(doc["spans"]), 1, "spans in the sample")
