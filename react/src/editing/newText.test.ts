import { expect, test, vi } from "vitest";
import type { Render } from "../api/types";
import { A4, aDoc, anInsert } from "../fixtures";
import { NEW_TEXT_ASCENT_EM, NEW_TEXT_DESCENT_EM } from "./constants";
import { change, createEditor } from "./editor";
import { isUnderNewText, keptNewTexts, moveNewText, openNewTextAt } from "./newText";
import { typeIntoNewText } from "./typing";

vi.mock(import("../api/client"), async (original) => ({
  ...(await original()),
  renderStrips: vi.fn(() => new Promise<Render>(() => undefined)),
}));

test("new text moved past the page's edge stays on it: its line ends at the right edge, its letters' feet and heads on the page", () => {
  const editor = createEditor(new File(["%PDF-"], "a.pdf"), aDoc(), 2);
  change(editor, { kind: "add", edits: [anInsert({ origin: [400, A4.height - 20], size: 10 })] });
  const newTextId = keptNewTexts(editor.store.get().reading)[0]?.newTextId ?? 0;
  const originOf = () => keptNewTexts(editor.store.get().reading)[0]?.edit.origin;
  moveNewText(editor, newTextId, { by: [300, 20], nudge: false, widthPt: 120 });
  expect(originOf()).toEqual([A4.width - 120, A4.height - 10 * NEW_TEXT_DESCENT_EM]);
  moveNewText(editor, newTextId, { by: [0, -A4.height], nudge: true, widthPt: 120 });
  expect(originOf()).toEqual([A4.width - 120, 10 * NEW_TEXT_ASCENT_EM]);
});

test("new text typed past the room to its right moves its start left so it ends at the edge, never past the left edge", () => {
  const editor = createEditor(new File(["%PDF-"], "a.pdf"), aDoc(), 2);
  openNewTextAt(editor, 0, [560, 300]);
  const originOf = () => {
    const { draft } = editor.store.get();
    return draft?.kind === "newText" ? draft.origin : undefined;
  };
  const [, baseline] = originOf() ?? [];
  typeIntoNewText(editor, "Signed", { widthOf: () => 20 });
  expect(originOf()).toEqual([560, baseline]);
  typeIntoNewText(editor, "Signed by M. Halvorsen", { widthOf: () => 120 });
  expect(originOf()).toEqual([A4.width - 120, baseline]);
  typeIntoNewText(editor, "Signed by M. Halvorsen, and more than a page holds", { widthOf: () => A4.width + 50 });
  expect(originOf()).toEqual([0, baseline]);
});

test("a box is under new text that lies over any of it, not under one that only meets its edge or sits beside it", () => {
  const box = { x0: 72, y0: 100, x1: 200, y1: 112 };
  const overItsEnd = { x0: 190, y0: 108, x1: 260, y1: 121 };
  const onTheLineBelow = { x0: 72, y0: 112, x1: 200, y1: 125 };
  const beside = { x0: 300, y0: 100, x1: 360, y1: 112 };
  expect(isUnderNewText(box, [])).toBe(false);
  expect(isUnderNewText(box, [overItsEnd])).toBe(true);
  expect(isUnderNewText(box, [onTheLineBelow])).toBe(false);
  expect(isUnderNewText(box, [beside])).toBe(false);
  expect(isUnderNewText(box, [beside, overItsEnd])).toBe(true);
});
