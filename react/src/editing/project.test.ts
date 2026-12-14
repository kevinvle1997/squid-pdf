import { describe, expect, test } from "vitest";
import shared from "../../../tests/editing/page_order_cases.json";
import redactedWords from "../../../tests/editing/redacted_words_cases.json";
import type { Edit, Insert } from "../api/types";
import { A4, aBoldSentence, aDeletePage, aDoc, anInsert, aRedact, aReplace, aSpan } from "../fixtures";
import { EMPTY_HISTORY, entriesOf, type History, historyReducer } from "./history";
import { pageOrder, project, redactedRangesOnLine } from "./project";

const SPANS = [aSpan({ id: "a" }), aSpan({ id: "b" }), aSpan({ id: "c", page: 1 })];
const insert = anInsert({ page: 1, origin: [72, 300], size: 12 });

const add = (history: History, ...edits: Edit[]) => historyReducer(history, { kind: "add", edits });
const read = (history: History) => project({ spans: SPANS, pages: [A4, A4] }, entriesOf(history));

describe("a redaction of some words of a span", () => {
  test("reads by the field's units, runs that overlap, meet or make all of it taken in, and each is sent", () => {
    const card = aSpan({ id: "card", text: "\u{1D400} 12 34 56" });
    const readCard = (...edits: Edit[]) =>
      project({ spans: [card], pages: [A4] }, entriesOf(add(EMPTY_HISTORY, ...edits)));
    const reading = readCard(
      aRedact("card", { range: [2, 4] }),
      aRedact("card", { range: [3, 7] }),
      aRedact("card", { range: [8, 10] }),
    );
    expect(reading.spans.get("card")?.redacted).toEqual([
      { start: 3, end: 8 },
      { start: 9, end: 11 },
    ]);
    expect(reading.edits).toHaveLength(3);
    expect(readCard(aRedact("card", { range: [2, 4] }), aRedact("card")).spans.get("card")?.redacted).toBe("whole");
  });

  test.each(redactedWords.merged)("runs merge as the server merges them: $what", ({ ranges, merged }) => {
    const line = aSpan({ id: "line", text: "abcdefghijklmnopqrstuvwxyz" });
    const edits = ranges.map(([start = 0, end = 0]) => aRedact("line", { range: [start, end] }));
    const reading = project({ spans: [line], pages: [A4] }, entriesOf(add(EMPTY_HISTORY, ...edits)));
    expect(reading.spans.get("line")?.redacted).toEqual(merged.map(([start, end]) => ({ start, end })));
  });
});

test("a span reads as its last replace, and only that one is sent; changed back, nothing is", () => {
  const reading = read(add(add(EMPTY_HISTORY, aReplace("a", "one")), aReplace("a", "two")));
  expect(reading.spans.get("a")?.text).toBe("two");
  expect(reading.edits).toEqual([aReplace("a", "two")]);
  const back = read(add(add(EMPTY_HISTORY, aReplace("a", "one")), aReplace("a", "was a")));
  expect([back.spans.size, back.pages.size, back.edits]).toEqual([0, 0, []]);
});

describe("new text, version by version", () => {
  const moved = { ...insert, origin: [80, 310] as [number, number] };
  const revise = (
    history: History,
    { replaces, edit, folds = false }: { replaces: number; edit: Insert; folds?: boolean },
  ) => historyReducer(history, { kind: "revise", replaces, edit, folds });

  test("a later version replaces the earlier in the edits sent, read under its first version's id", () => {
    const reading = read(revise(add(add(EMPTY_HISTORY, aReplace("a", "one")), insert), { replaces: 2, edit: moved }));
    expect(reading.edits).toEqual([aReplace("a", "one"), moved]);
    expect(reading.pages.get(1)?.newTexts).toEqual([{ id: 3, newTextId: 2, edit: moved }]);
  });

  test("nudges in a row are one step: one undo goes back to where it was before them", () => {
    const nudged = (by: number) => ({ ...insert, origin: [72 + by, 300] as [number, number] });
    const once = revise(add(EMPTY_HISTORY, insert), { replaces: 1, edit: nudged(1) });
    const twice = revise(once, { replaces: 2, edit: nudged(2), folds: true });
    const thrice = revise(twice, { replaces: 3, edit: nudged(3), folds: true });
    expect(thrice.done).toHaveLength(2);
    expect(read(thrice).edits).toEqual([nudged(3)]);
    expect(read(historyReducer(thrice, { kind: "undo" })).edits).toEqual([insert]);
  });
});

test.each(shared.cases)(
  "the pages the download keeps: $what, as the server keeps them",
  ({ page_count, edits, order }) => {
    const deletes = edits.map(({ page }) => aDeletePage(page));
    expect(pageOrder(page_count, deletes)).toEqual(order);
  },
);

test("on a line, a span redacted whole reads as redacted from its first letter to its last, unless all the line is", () => {
  const { spans } = aBoldSentence();
  const redacted = add(EMPTY_HISTORY, aRedact("bold"), aRedact("after", { range: [2, 5] }));
  const reading = project(aDoc({ spans }), entriesOf(redacted));
  const rangesOf = (id: string, lineRedacted = false) => redactedRangesOnLine(reading.spans.get(id), { lineRedacted });
  expect(rangesOf("before")).toEqual([]);
  expect(rangesOf("bold")).toEqual([{ start: 0, end: 5 }]);
  expect(rangesOf("after")).toEqual([{ start: 2, end: 5 }]);
  expect(rangesOf("bold", true)).toEqual([]);
});

describe("a line's edit", () => {
  const { spans } = aBoldSentence();
  const reads = (...words: string[]): Edit => ({
    kind: "replace_runs",
    runs: spans.map((span, index) => ({ span_id: span.id, text: words[index] ?? span.text })),
  });
  const typedBold = reads("Text is grouped into ", "SPANS");

  test("is every run's reading once one changes, the rest not counted as changed, and is sent", () => {
    const reading = project(aDoc({ spans }), entriesOf(add(EMPTY_HISTORY, typedBold)));
    expect([...reading.spans.values()].map(({ text, replaced }) => [text, replaced])).toEqual([
      ["Text is grouped into ", false],
      ["SPANS", true],
      [" (one style)", false],
    ]);
    expect(reading.edits).toEqual([typedBold]);
  });

  test("a later edit of one of its spans, or its redaction, takes the whole line's edit back", () => {
    const later = add(add(EMPTY_HISTORY, typedBold), aReplace("after", " now"));
    expect(project(aDoc({ spans }), entriesOf(later)).edits).toEqual([aReplace("after", " now")]);
    const redacted = add(add(EMPTY_HISTORY, typedBold), aRedact("before"));
    expect(project(aDoc({ spans }), entriesOf(redacted)).edits).toEqual([aRedact("before")]);
  });
});
