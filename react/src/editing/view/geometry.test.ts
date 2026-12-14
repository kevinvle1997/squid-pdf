import { describe, expect, test } from "vitest";
import { A4, aFit, aSpan } from "../../fixtures";
import {
  FIELD_SPARE_EM,
  HANDWRITING_STEP,
  NEW_TEXT_ASCENT_EM,
  NEW_TEXT_DESCENT_EM,
  NEW_TEXT_FIELD_MIN_EM,
  PX_PER_PT,
  SLIP_GAP_PT,
} from "../constants";
import {
  markBoxOf,
  newTextFieldWidthPt,
  newTextSlipLineOf,
  pinnedUnder,
  points,
  previewStyleOf,
  slipPlaceOf,
  slipSideOf,
  widestSheetOf,
} from "./geometry";

describe("a span's mark", () => {
  test("runs as far as a replacement left long is drawn, so all of it can be pointed at and pressed", () => {
    const span = aSpan({ id: "s", bbox: { x0: 100, y0: 0, x1: 200, y1: 12 } });
    const longer = aFit({ delta_pt: 40 });
    expect(markBoxOf(span, { replaced: true, fit: longer })).toEqual({ x0: 100, y0: 0, x1: 240, y1: 12 });
    expect(markBoxOf(span, { replaced: true, fit: aFit({ delta_pt: 40, strategy: "shrink" }) })).toEqual(span.bbox);
    expect(markBoxOf(span, { replaced: true, fit: aFit({ delta_pt: -30 }) })).toEqual(span.bbox);
    expect(markBoxOf(span, { replaced: false, fit: longer })).toEqual(span.bbox);
    expect(markBoxOf(span, { replaced: true, fit: undefined })).toEqual(span.bbox);
  });
});

const TALL = { top: Infinity, bottom: Infinity, pagesStart: Infinity, pagesEnd: Infinity, zoomControl: null };

function placed(left: string, top: string) {
  return { left: 0, top: 0, translate: `${left} ${top}` };
}

function placedOver(left: string, foot: string) {
  return { left: 0, bottom: 0, translate: `${left} ${foot}` };
}

describe("what's set under a box", () => {
  test("is pinned at its left edge, or at its right edge in the page's right half, so it stays on the page", () => {
    const page = { width: 600 };
    expect(pinnedUnder({ x0: 60, x1: 200, y1: 56 }, page)).toEqual({ top: "10cqw", left: "10%" });
    expect(pinnedUnder({ x0: 480, x1: 540, y1: 56 }, page)).toEqual({ top: "10cqw", right: "10%" });
  });
});

describe("a slip under a line near the window's foot", () => {
  const line = { x0: 72, y0: 700, x1: 152, y1: 720 };
  const size = { width: 175, height: 80 };
  const room = { ...TALL, left: 0, right: 0, top: -100, bottom: 760 - 842 };
  const lastPage = { ...room, top: -400, bottom: 60, pagesEnd: 60 };

  test.each([
    {
      what: "hangs above its line when under it would reach the zoom control",
      at: line,
      asked: { size, room: { ...room, bottom: 820 - 842, zoomControl: { left: 200, bottom: 790 - 842 } } },
      side: "above",
    },
    {
      what: "near its page's top, hangs above it over the page before when the window has room there",
      at: { x0: 72, y0: 30, x1: 152, y1: 50 },
      asked: { size, room: { ...room, top: 300, bottom: 100 - 842 } },
      side: "above",
    },
    {
      what: "held under its line, hangs above it once it grows past the pages' end, which no scroll shows",
      at: line,
      asked: { size: { width: 175, height: 300 }, room: lastPage, held: "below" as const },
      side: "above",
    },
    {
      what: "held over its line once under it passed the pages' end, stays there as it shrinks",
      at: line,
      asked: { size: { width: 175, height: 40 }, room: lastPage, held: "above" as const },
      side: "above",
    },
  ])("$what", ({ at, asked, side }) => {
    expect(slipSideOf(at, A4, asked)).toBe(side);
  });
});

describe("the widest sheet", () => {
  const landscape = { ...A4, width: A4.height, height: A4.width };

  test("is the widest page's, wherever it comes in the document", () => {
    expect(widestSheetOf([A4, landscape, A4])).toEqual({ "--sheet-width": `${A4.height * PX_PER_PT}px` });
    expect(widestSheetOf([A4, A4])).toEqual({ "--sheet-width": `${A4.width * PX_PER_PT}px` });
  });

  test("measures a page as it's shown: a quarter turn shows its height across", () => {
    expect(widestSheetOf([A4, { ...A4, turn_cw: 90 }])).toEqual({ "--sheet-width": `${A4.height * PX_PER_PT}px` });
    expect(widestSheetOf([A4, { ...landscape, turn_cw: 90 }])).toEqual(widestSheetOf([A4]));
  });
});

describe("a slip on a turned page", () => {
  const line = { x0: 40, y0: 10, x1: 140, y1: 20 };
  const under = 20 + SLIP_GAP_PT;

  test("is set under its line, unturned, by the corner that keeps it off the line as the line is shown", () => {
    expect(slipPlaceOf(line, { ...A4, turn_cw: 90 })).toEqual({
      top: points(40, { width: 842 }),
      right: `${(under / 842) * 100}%`,
    });
    expect(slipPlaceOf(line, { ...A4, turn_cw: 180 })).toEqual({
      bottom: `${(under / 842) * 100}%`,
      right: `${(40 / 595) * 100}%`,
    });
    expect(slipPlaceOf(line, { ...A4, turn_cw: 270 })).toEqual({
      bottom: `${(40 / 595) * 100}%`,
      left: `${(under / 842) * 100}%`,
    });
  });

  test("near the page's foot with no room either side, has its slip before its start, else past its end, never over it", () => {
    const nearFoot = { x0: 72, y0: 800, x1: 152, y1: 820 };
    const across = { width: 842 };
    const wide = { width: 830, height: 60 };
    expect(slipPlaceOf(nearFoot, { ...A4, turn_cw: 90 }, { size: wide })).toEqual(
      placedOver(points(0, across), points(72 - SLIP_GAP_PT - 595, across)),
    );
    const tall = { width: 830, height: 100 };
    expect(slipPlaceOf(nearFoot, { ...A4, turn_cw: 90 }, { size: tall, endPt: 300 })).toEqual(
      placed(points(0, across), points(300 + SLIP_GAP_PT, across)),
    );
  });
});

describe("a preview of a span's words", () => {
  test("sits in the span's place, a line as tall as the span, set at the way out's scale, its letters and words as far apart as the span's", () => {
    const span = aSpan({ id: "s", size: 10, bbox: { x0: 59.5, y0: 84.2, x1: 119, y1: 96.2 } });
    const style = previewStyleOf(span, A4, { face: "Liberation Serif Regular", scale: { size: 0.5, scaleX: 1 } });
    expect(style).toMatchObject({ left: "10%", top: "10%", minWidth: "10%", fontSize: `${(5 / 595) * 100}cqw` });
    expect(style.lineHeight).toBe(`${(12 / 595) * 100}cqw`);
    expect(style.letterSpacing).toBeUndefined();
    const spaced = aSpan({ id: "s", letter_spacing_em: 0.05 });
    const spacedStyle = previewStyleOf(spaced, A4, { face: "Liberation Serif Regular", scale: { size: 1, scaleX: 1 } });
    expect(spacedStyle.letterSpacing).toBe("0.05em");
    expect(spacedStyle.wordSpacing).toBeUndefined();
    const wordsApart = aSpan({ id: "s", word_spacing_em: 0.2 });
    const apartStyle = previewStyleOf(wordsApart, A4, {
      face: "Liberation Serif Regular",
      scale: { size: 1, scaleX: 1 },
    });
    expect(apartStyle.wordSpacing).toBe("0.2em");
  });

  test("is narrowed by the span's own horizontal scaling and the way out's together, and still covers the span", () => {
    const narrowed = aSpan({ id: "s", horizontal_scale: 0.5, bbox: { x0: 59.5, y0: 84.2, x1: 119, y1: 96.2 } });
    const style = previewStyleOf(narrowed, A4, { face: "Liberation Serif Regular", scale: { size: 1, scaleX: 0.8 } });
    expect(style).toMatchObject({ transform: "scaleX(0.4)", minWidth: "25%" });
  });
});

describe("new text's place", () => {
  test("its field is as wide as it draws, never narrower than a couple of letters, with room for the caret", () => {
    expect(newTextFieldWidthPt({ size: 10 }, 100)).toBe(100 + 10 * FIELD_SPARE_EM);
    expect(newTextFieldWidthPt({ size: 10 }, 0)).toBe(10 * NEW_TEXT_FIELD_MIN_EM + 10 * FIELD_SPARE_EM);
  });

  test("its slip hangs under the line as a handwriting face would set it, so choosing one doesn't move it", () => {
    const line = newTextSlipLineOf({ origin: [72, 400], size: 10 }, { nearSize: 10, fieldWidthPt: 50 });
    const handwritten = 10 * HANDWRITING_STEP;
    expect(line).toEqual({
      x0: 72,
      y0: 400 - handwritten * NEW_TEXT_ASCENT_EM,
      x1: 122,
      y1: 400 + handwritten * NEW_TEXT_DESCENT_EM,
    });
  });
});
