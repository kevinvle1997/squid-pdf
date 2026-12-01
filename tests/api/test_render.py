from __future__ import annotations

import base64
import json
import math
import random
import re
from pathlib import Path

import pymupdf
import pytest

from squidpdf.core import COPY_PLACES, Message, words
from squidpdf.core.constants import TOLERANCE_PT
from squidpdf.core.pdf.mupdf import open_driver
from squidpdf.documents.store import FolderStore
from squidpdf.editing import constants as editing_constants
from tests.api.conftest import (
    InProcess,
    around,
    drawn_page,
    edit_counts,
    export_lines,
    pixels_of,
    refusing_own_copies,
    render,
    span_starting,
    upload,
    verdicts_of,
)
from tests.conftest import (
    NAME_COPIES,
    REDACTED_NAME,
    each_letter,
    in_a_copy_lacking,
    with_hidden_copies,
)
from tests.helpers import (
    assert_at_least,
    assert_close,
    assert_equal,
    assert_in,
    assert_problem,
    assert_true,
)

_SCALE = 2
_LONGER = "!!"
_OFF_GRID_PT = 80.3  # a strip edge between pixels at any scale
_LOWERED = 3
_REACT_EDITING = Path(__file__).parents[2] / "react" / "src" / "editing"
_INSERT = {"kind": "insert", "page": 0, "origin": [72, 700], "text": "Signed", "size": 12}
_SHADING = (
    "<</ShadingType 2/ColorSpace/DeviceRGB/Coords[250 40 340 180]"
    "/Function<</FunctionType 2/Domain[0 1]/C0[0.8 0.1 0.1]/C1[0.1 0.1 0.8]/N 1>>>>"
)
_ACROSS_THE_STRIP = (
    "q 1 0 0 -1 0 842 cm "
    "q 250.3 40.7 90 140 re W n /Sh sh Q "
    "0.1 0.6 0.2 rg 360.3 40.7 m 440.9 110.2 l 370.6 180.4 l h f "
    "q 460.37 60 m 505 40 l 549.61 60 l 549.61 180 l 460.37 180 l h W n "
    "0.2 0.2 0.8 rg 450 30 110 160 re f Q "
    "Q"
)


_LACKING_LINE = "Total 14 €"


@pytest.fixture(scope="module")
def lacking_a_letter(tmp_path_factory) -> bytes:
    path = str(tmp_path_factory.mktemp("fx") / "lacking.pdf")
    return Path(in_a_copy_lacking(path, text=_LACKING_LINE, lacking="€")).read_bytes()


def _png(image: dict) -> bytes:
    return base64.b64decode(image["image"])


def _drawn_across(pdf: bytes) -> bytes:
    doc = pymupdf.open(stream=pdf, filetype="pdf")
    page = doc[0]
    page.insert_image(pymupdf.Rect(20.3, 40.7, 120.1, 180.9), pixmap=_noise(300, 400))
    page.insert_image(pymupdf.Rect(130.3, 40.7, 230.1, 180.9), pixmap=_noise(17, 23))
    shading = doc.get_new_xref()
    doc.update_object(shading, _SHADING)
    resources = int(doc.xref_get_key(page.xref, "Resources")[1].split()[0])
    doc.xref_set_key(resources, "Shading", f"<</Sh {shading} 0 R>>")
    drawing = doc.get_new_xref()
    doc.update_object(drawing, "<<>>")
    doc.update_stream(drawing, _ACROSS_THE_STRIP.encode())
    contents = " ".join(f"{xref} 0 R" for xref in [*page.get_contents(), drawing])
    doc.xref_set_key(page.xref, "Contents", f"[{contents}]")
    return doc.tobytes()


def _noise(width: int, height: int) -> pymupdf.Pixmap:
    samples = random.Random(0).randbytes(width * height * 3)
    return pymupdf.Pixmap(pymupdf.csRGB, width, height, samples, False)


def test_a_replace_too_long_says_by_how_much_and_a_way_out_taken_says_nothing(mine, doc):
    span = span_starting(doc, 0, "Made")
    edit = {"kind": "replace", "span_id": span["id"], "text": span["text"] + _LONGER}

    fit = render(mine, doc, [edit], [around(span)]).json()["fits"][span["id"]]

    past_tolerance = math.nextafter(TOLERANCE_PT, math.inf)
    assert_at_least(fit["delta_pt"], past_tolerance, "points past the original")
    assert_equal(fit["options"], ["shrink", "condense", "as-is"], "the ways out")
    [part] = fit["message_parts"]
    percent = part["params"]["percent"]
    assert_equal(
        fit["message"], words.sentence("too_long").format(percent=percent), "the message"
    )
    wide = span["bbox"]["x1"] - span["bbox"]["x0"]
    assert_close(
        percent, fit["delta_pt"] / wide * 100, 1, "how far past, as a share of the line"
    )
    shrunk_edit = {**edit, "strategy": "shrink"}
    shrunk = render(mine, doc, [shrunk_edit], [around(span)]).json()["fits"][span["id"]]
    assert_equal((shrunk["strategy"], shrunk["message"]), ("shrink", None), "a way out taken")


_EVERY_PLACE_SAID = " ".join(
    [
        words.render(
            Message(
                "hidden_copies",
                {"places": [words.sentence(f"place_{place}") for place in COPY_PLACES]},
            )
        ),
        words.render(Message("signatures_removed")),
    ]
)


def test_a_redaction_drawn_names_each_place_the_file_also_kept_its_words(mine):
    doc = upload(mine, with_hidden_copies([*NAME_COPIES, "signature"])).json()
    name = span_starting(doc, 0, REDACTED_NAME)

    rendered = render(mine, doc, [{"kind": "redact", "span_id": name["id"]}], [around(name)])

    named = [*COPY_PLACES, "signatures"]
    expected = {"verified": True, "hidden_copies": named, "message": _EVERY_PLACE_SAID}
    assert_equal(verdicts_of(rendered.json()), {name["id"]: expected}, "what render says")


def _said_of(rendered: dict, span: dict, rest: list[Message]) -> str | None:
    """Each a whole sentence, so they join as sentences do, not as the parts of one."""
    places = rendered["redactions"][span["id"]]["hidden_copies"]
    named = [words.sentence(f"place_{place}", words.ENGLISH) for place in places]
    hidden = [Message("hidden_copies", {"places": named})] if named else []
    said = [words.render(message) for message in rest + hidden]
    return " ".join(said) or None


_ACCOUNT = "(Acct 1234 Name) Tj ET"


@pytest.mark.parametrize(
    ("drawing", "starts", "asked", "rest"),
    [
        ("BT /F 12 Tf 72 100 Td [(Acct) -333 (1234) -333 (Name)] TJ ET", "Acct", [5, 9], []),
        (
            "BT /F 12 Tf 0.7071 0.7071 -0.7071 0.7071 72 72 Tm " + _ACCOUNT,
            "Acct",
            [5, 9],
            [Message("rest_of_line_removed", {"text": "1234", "page": 1})],
        ),
        (
            "BT /F 12 Tf 72 100 Td (Acct ) Tj /Span <</ActualText (9999)>> BDC (1234) Tj EMC "
            "( Name) Tj ET",
            "Acct",
            [5, 9],
            [Message("rest_of_line_removed", {"text": "9999", "page": 1})],
        ),
    ],
    ids=[
        "spaced out with no space drawn",
        "at an angle: letters past the words go too",
        "marked content that says other words: the whole line goes",
    ],
)
def test_what_a_redactions_erase_did_to_the_rest_of_its_line_is_said_only_when_true(
    mine, drawing, starts, asked, rest
):
    doc = upload(mine, drawn_page(drawing)).json()
    span = span_starting(doc, 0, starts)
    edits = [{"kind": "redact", "span_id": span["id"], "range": asked}]

    rendered = render(mine, doc, edits, [{"page": 0}]).json()

    said = rendered["redactions"][span["id"]]
    assert_equal(said["verified"], True, "whether the words are gone")
    assert_equal(said["message"], _said_of(rendered, span, rest), "what render says of it")


def test_each_run_of_words_redacted_comes_with_the_box_its_letters_take(mine):
    sent = drawn_page("BT /F 12 Tf 0 1 -1 0 100 72 Tm (Acct 1234 Name) Tj ET")
    doc = upload(mine, sent).json()
    span = span_starting(doc, 0, "Acct")
    edits = [{"kind": "redact", "span_id": span["id"], "range": [5, 9]}]

    rendered = render(mine, doc, edits, [{"page": 0}]).json()

    [run] = rendered["redactions"][span["id"]]["runs"]
    assert_equal(run["range"], [5, 9], "the run's words, by code point")
    box = run["box"]
    page = pymupdf.open(stream=sent, filetype="pdf")[0]
    for char in each_letter(page.get_text("rawdict")["blocks"]):
        x0, y0, x1, y1 = char["bbox"]
        middle = ((x0 + x1) / 2, (y0 + y1) / 2)
        inside = box["x0"] <= middle[0] <= box["x1"] and box["y0"] <= middle[1] <= box["y1"]
        assert_equal(inside, char["c"] in "1234", f"whether {char['c']!r} is in the box")


def test_new_text_over_the_line_moves_none_of_the_rest_of_it(mine):
    doc = upload(mine, drawn_page(f"BT /F 12 Tf 72 100 Td {_ACCOUNT}")).json()
    span = span_starting(doc, 0, "Acct")
    box = span["bbox"]
    insert = {**_INSERT, "origin": [box["x0"] + 28, box["y1"] - 3], "text": "XXXX"}
    edits = [{"kind": "redact", "span_id": span["id"], "range": [5, 9]}, insert]

    rendered = render(mine, doc, edits, [{"page": 0}]).json()

    said = rendered["redactions"][span["id"]]
    assert_equal((said["verified"], said["message"]), (True, None), "what render says of it")


def test_every_place_a_file_keeps_a_hidden_copy_has_its_word():
    for place in COPY_PLACES:
        assert_in(f"place_{place}", words.CATALOGS[words.ENGLISH], "the places named")


def test_rows_with_no_edits_are_the_page_image_exactly(mine, pdf_bytes):
    scale = 3
    pdf = _drawn_across(pdf_bytes)
    doc = upload(mine, pdf).json()
    delivery = span_starting(doc, 1, "Delivery")
    edit = {"kind": "replace", "span_id": delivery["id"], "text": "Delivery begins 2 March"}
    strip = {"page": 0, "y0": _OFF_GRID_PT, "y1": _OFF_GRID_PT + 60}

    strip_image = render(mine, doc, [edit], [strip], scale=scale).json()["images"][0]
    whole_page = render(mine, doc, [edit], [{"page": 0}], scale=scale).json()["images"][0]

    params = {"scale": scale, "build": doc["build"]}
    page_png = mine.get(f"/api/documents/{doc['id']}/pages/0", params=params).content
    assert_equal(_png(whole_page), page_png, "the whole page, against the page image")
    matrix = pymupdf.Matrix(scale, scale)
    drawn = pymupdf.open(stream=pdf, filetype="pdf")[0].get_pixmap(matrix=matrix, alpha=False)
    assert_true(pixels_of(page_png) == drawn.samples, "the page image is the page drawn")
    # Color in three channels: the path pictures, a shading and paths take.
    assert_equal(pymupdf.Pixmap(page_png).n, 3, "channels in the page image")
    strip_png = _png(strip_image)
    rows = pymupdf.Pixmap(strip_png)
    top = round(strip_image["y"] * scale)
    expected = drawn.samples[top * drawn.stride : (top + rows.height) * drawn.stride]
    assert_equal(rows.width, drawn.width, "strip width")
    assert_true(
        pixels_of(strip_png) == expected, f"the strip at y={strip_image['y']} matches its rows"
    )


@pytest.mark.parametrize(
    "character",
    ["\n", "\ud800", "\u202e"],
    ids=["line break", "half an emoji", "bidi override"],
)
def test_new_text_that_isnt_one_line_of_letters_is_a_bad_request(mine, doc, character):
    span = span_starting(doc, 0, "Made")
    replace = {"kind": "replace", "span_id": span["id"], "text": f"Made{character}on"}
    insert = {**_INSERT, "text": f"Sig{character}ned"}

    for edit in (replace, insert):
        body = {"edits": [edit], "scale": _SCALE, "regions": [{"page": 0}]}
        # Escaped, as a browser's JSON.stringify sends half an emoji.
        response = mine.post(
            f"/api/documents/{doc['id']}/render",
            content=json.dumps(body),
            headers={"Content-Type": "application/json"},
        )
        assert_problem(response, "invalid_request", 400)
        assert_in("text", response.json()["debug"], "what a developer reads")


def test_new_text_with_joiners_or_a_narrow_space_is_drawn(mine, doc):
    span = span_starting(doc, 0, "Made")
    joined = "\u200d\u200c\u202f\u206a"
    replace = {"kind": "replace", "span_id": span["id"], "text": f"Made{joined}on"}
    insert = {**_INSERT, "text": f"Sig{joined}ned"}

    response = render(mine, doc, [replace, insert], [{"page": 0}])

    assert_equal(response.status_code, 200, "joiners and a narrow space drawn, not refused")


def test_more_regions_or_pages_than_a_render_draws_are_a_bad_request(mine, doc, monkeypatch):
    monkeypatch.setattr(editing_constants, "MAX_REGIONS", _LOWERED)
    monkeypatch.setattr(editing_constants, "MAX_RENDER_PAGES", 1)
    strips = [{"page": 0, "y0": 100 * row, "y1": 100 * row + 50} for row in range(_LOWERED + 1)]
    pages = [{"page": 0, "y0": 100, "y1": 150}, {"page": 1, "y0": 100, "y1": 150}]

    for regions, past in ((strips, "regions"), (pages, "pages")):
        response = render(mine, doc, [], regions)
        assert_problem(response, "invalid_request", 400)
        assert_in(past, response.json()["debug"], "what a developer reads")


def test_the_browser_asks_for_no_more_pages_than_a_render_draws():
    constants_ts = (_REACT_EDITING / "constants.ts").read_text()
    batch = re.search(r"export const RENDER_PAGES_AT_ONCE = (\d+);", constants_ts)
    assert_true(batch is not None, "react/src/editing/constants.ts names RENDER_PAGES_AT_ONCE")
    said = "pages the browser asks for at once (RENDER_PAGES_AT_ONCE) beside the server's limit"
    assert_equal(int(batch[1]) if batch else None, editing_constants.MAX_RENDER_PAGES, said)


@pytest.mark.parametrize(
    "regions",
    [
        [{"page": 0, "y0": 900, "y1": 1000}],
        [{"page": 0, "y0": 100, "y1": 150}, {"page": 0, "y0": 140, "y1": 200}],
    ],
    ids=["a strip below the page", "strips that share rows"],
)
def test_regions_off_the_page_or_sharing_rows_are_a_bad_request(mine, doc, regions):
    assert_problem(render(mine, doc, [], regions), "invalid_request", 400)


@pytest.mark.parametrize(
    ("driver_factory", "verdict", "counted"),
    [
        (open_driver, ("exact", None), "edits_exact"),
        (refusing_own_copies, ("substitute", "Liberation Serif Regular"), "edits_substitute"),
    ],
    ids=["drawn in its own font", "on a page that refuses it"],
)
def test_an_edits_fit_says_how_it_is_drawn_as_its_export_counts_it(
    app, mine, lacking_a_letter, capsys, monkeypatch, driver_factory, verdict, counted
):
    monkeypatch.setattr(app.state, "pool", InProcess())
    monkeypatch.setattr(app.state, "documents", FolderStore(driver_factory))
    doc = upload(mine, lacking_a_letter).json()
    [span] = doc["spans"]
    edits = [{"kind": "replace", "span_id": span["id"], "text": "Total 2"}]

    fit = render(mine, doc, edits, [around(span)]).json()["fits"][span["id"]]
    counts = edit_counts(export_lines(mine, doc, edits, capsys))

    upload_verdict = (span["fidelity"], span["substitute"], span["in_file"])
    expected = ("substitute", "Liberation Serif Regular", True)
    assert_equal(upload_verdict, expected, "the span, judged on its own text, its copy usable")
    assert_equal((fit["fidelity"], fit["substitute"]), verdict, "the edit, as render says it")
    assert_equal(counts, {counted: "1"}, "the edit, as its export counts it")


def test_a_render_says_the_fit_of_each_edit_on_the_pages_it_draws_and_of_no_other(mine, doc):
    title = span_starting(doc, 0, "SERVICES")
    made = span_starting(doc, 0, "Made")
    elsewhere = next(span for span in doc["spans"] if span["page"] == 1)
    edits = [
        {"kind": "replace", "span_id": title["id"], "text": "SERVICE AGREEMENT"},
        {"kind": "replace", "span_id": made["id"], "text": made["text"] + " too"},
        {"kind": "replace", "span_id": elsewhere["id"], "text": elsewhere["text"] + " too"},
        _INSERT,
        {**_INSERT, "page": 1},
    ]

    # Only the title's rows are drawn: the line under it is fitted too, being on the page.
    first_page = render(mine, doc, edits, [around(title)]).json()
    both_pages = render(mine, doc, edits, [around(title), {"page": 1}]).json()

    def fitted(rendered: dict) -> tuple[list[str], list[int]]:
        return sorted(rendered["fits"]), [fit["edit"] for fit in rendered["insert_fits"]]

    on_first = sorted([title["id"], made["id"]])
    assert_equal(fitted(first_page), (on_first, [3]), "the first page's edits alone")
    every_span = sorted([title["id"], made["id"], elsewhere["id"]])
    assert_equal(fitted(both_pages), (every_span, [3, 4]), "both pages' edits")
    assert_equal(first_page["skipped"], [], "no edit is skipped for its page not being drawn")


_PAGE_FONT = "the page's"


@pytest.mark.parametrize(
    ("driver_factory", "font", "text", "verdict"),
    [
        (open_driver, "Caveat Bold", "Ω Smith", ("substitute", "Noto Sans Bold")),
        (open_driver, _PAGE_FONT, "Paid", ("exact", None)),
        (open_driver, _PAGE_FONT, "Paid €", ("substitute", "Liberation Serif Regular")),
    ],
)
def test_new_texts_fit_says_how_it_is_drawn_as_a_replaces_does(
    app, mine, lacking_a_letter, monkeypatch, driver_factory, font, text, verdict
):
    monkeypatch.setattr(app.state, "documents", FolderStore(driver_factory))
    doc = upload(mine, lacking_a_letter).json()
    [span] = doc["spans"]
    insert = {**_INSERT, "text": text, "font": span["font"] if font == _PAGE_FONT else font}

    [fit] = render(mine, doc, [insert], [{"page": 0}]).json()["insert_fits"]

    assert_equal((fit["fidelity"], fit["substitute"]), verdict, "the new text's verdict")
