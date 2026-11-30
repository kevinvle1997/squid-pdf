import { expect, test } from "vitest";
import type { Edit, SpanInfo } from "../api/types";
import { A4, aDoc, aReplace, aSpan } from "../fixtures";
import { EMPTY_HISTORY, entriesOf, historyReducer } from "./history";
import { project, UNEDITED } from "./project";
import { bottomOf, merged, regionsFor, rowOf, stalePages } from "./redrawRegions";

const spanAt = (y0: number, y1: number, page = 0): SpanInfo =>
  aSpan({ id: `s${page}-${y0}`, page, bbox: { x0: 72, y0, x1: 100, y1 } });
const SPANS = [spanAt(100, 112), spanAt(300, 312), spanAt(100, 112, 1)];
const [TOP, BOTTOM, OTHER] = SPANS as [SpanInfo, SpanInfo, SpanInfo];
const readingOf = (...edits: Edit[]) =>
  project(aDoc({ spans: SPANS }), entriesOf(historyReducer(EMPTY_HISTORY, { kind: "add", edits })));

test("strips to redraw reach just past their spans and never past the page, one per line, top first", () => {
  expect(rowOf(spanAt(0, 12), A4).y0).toBe(0);
  expect(rowOf(spanAt(835, 842), A4).y1).toBe(842);
  expect(
    merged([
      { y0: 98, y1: 114 },
      { y0: 99, y1: 113 },
    ]),
  ).toEqual([{ y0: 98, y1: 114 }]);
  const reading = readingOf(aReplace(BOTTOM.id), aReplace(TOP.id));
  expect(regionsFor(0, A4, reading.pages.get(0) ?? { spans: [], newTexts: [] })).toEqual([
    { page: 0, y0: 98, y1: 114 },
    { page: 0, y0: 298, y1: 314 },
  ]);
});

test("a page is stale while its strips were drawn from other edits than it reads, edits since undone or a render that failed", () => {
  const reading = readingOf(aReplace(TOP.id), aReplace(OTHER.id));
  expect(stalePages(reading, new Map())).toEqual(new Set([0, 1]));
  expect(stalePages(reading, new Map([[0, reading]]))).toEqual(new Set([1]));
  expect(stalePages(UNEDITED, new Map([[0, readingOf(aReplace(TOP.id))]]))).toEqual(new Set([0]));
  expect(stalePages(UNEDITED, new Map([[0, UNEDITED]]))).toEqual(new Set());
});

test("a strip the server drew ends where the region asked for ends, though its top was rounded to a pixel row", () => {
  const regions = [
    { page: 0, y0: 98, y1: 114 },
    { page: 0, y0: 298, y1: 314 },
    { page: 1, y0: 98 },
  ];
  expect(bottomOf({ page: 0, y: 297.75 }, regions, A4)).toBe(314);
  expect(bottomOf({ page: 1, y: 98 }, regions, A4)).toBe(A4.height);
});
