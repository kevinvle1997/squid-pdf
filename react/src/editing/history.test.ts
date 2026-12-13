import { expect, test } from "vitest";
import type { Edit } from "../api/types";
import { aReplace } from "../fixtures";
import { EMPTY_HISTORY, entriesOf, type History, historyReducer } from "./history";

const add = (history: History, ...edits: Edit[]) => historyReducer(history, { kind: "add", edits });

test("every edit has an id of its own, kept through undo and redo, and never given again after an undo", () => {
  const history = add(add(EMPTY_HISTORY, aReplace("a", "one"), aReplace("b", "two")), aReplace("c", "three"));
  expect(entriesOf(history).map((entry) => entry.id)).toEqual([1, 2, 3]);
  const again = historyReducer(historyReducer(history, { kind: "undo" }), { kind: "redo" });
  expect(entriesOf(again)).toEqual(entriesOf(history));
  const after = add(historyReducer(history, { kind: "undo" }), aReplace("d", "four"));
  expect(entriesOf(after).map((entry) => entry.id)).toEqual([1, 2, 4]);
  expect(historyReducer(after, { kind: "redo" })).toBe(after);
});

test("one edit can be taken out of the middle of a step by its id", () => {
  const history = add(EMPTY_HISTORY, aReplace("a", "x"), aReplace("b", "x"), aReplace("c", "x"));
  const [, middle] = entriesOf(history);
  const back = historyReducer(history, { kind: "remove", ids: new Set([middle?.id ?? 0]) });
  expect(entriesOf(back).map((entry) => entry.edit)).toEqual([aReplace("a", "x"), aReplace("c", "x")]);
});

test("edits taken out are a step of their own: undo brings them back where they were, and redo takes them out again", () => {
  const history = add(add(add(EMPTY_HISTORY, aReplace("a", "one")), aReplace("b", "two")), aReplace("c", "three"));
  const out = historyReducer(history, { kind: "remove", ids: new Set([2]) });
  expect(entriesOf(out).map((entry) => entry.id)).toEqual([1, 3]);
  const back = historyReducer(out, { kind: "undo" });
  expect(entriesOf(back)).toEqual(entriesOf(history));
  expect(entriesOf(historyReducer(back, { kind: "redo" }))).toEqual(entriesOf(out));
  expect(historyReducer(out, { kind: "remove", ids: new Set([2]) })).toBe(out);
});
