import { expect, test, vi } from "vitest";
import type { Render } from "../api/types";
import { aDoc, aFont, aSpan } from "../fixtures";
import { HANDWRITING_STEP } from "./constants";
import { createEditor, type Editor } from "./editor";
import { chooseFont, chosenFontOf, fontChoicesOf } from "./fontChoices";
import { openNewTextBelow } from "./newText";
import { typeInto } from "./typing";

vi.mock(import("../api/client"), async (original) => ({
  ...(await original()),
  renderStrips: vi.fn(() => new Promise<Render>(() => undefined)),
}));

const SERIF = aSpan({ id: "serif", font: "Times-Roman", size: 10, bbox: { x0: 72, y0: 100, x1: 200, y1: 112 } });
const SANS = aSpan({ id: "sans", font: "Helvetica", size: 10, bbox: { x0: 72, y0: 140, x1: 200, y1: 152 } });
const DOC = aDoc({ spans: [SERIF, SANS], fonts: [aFont("Times-Roman"), aFont("Helvetica")] });

function typingNewText(): Editor {
  const editor = createEditor(new File(["%PDF-"], "a.pdf"), DOC, 2);
  editor.store.set({
    shippedFaces: { handwriting: ["Caveat Regular", "Caveat Bold", "Great Vibes Regular"], failed: null },
  });
  openNewTextBelow(editor, SANS.id);
  typeInto(editor, "M. Halvorsen");
  return editor;
}

function draftIn(editor: Editor) {
  const { draft } = editor.store.get();
  if (draft?.kind !== "newText") throw new Error("new text is being typed");
  return draft;
}

test("new text's slip offers the page's own fonts in the order its text comes, then the handwriting faces we ship", () => {
  const editor = typingNewText();
  const { page, handwriting } = fontChoicesOf(editor.store.get(), draftIn(editor));
  expect(page.map((choice) => choice.label)).toEqual(["Times Roman", "Helvetica"]);
  expect(handwriting.map((choice) => choice.label)).toEqual(["Caveat", "Caveat Bold", "Great Vibes"]);
  expect(chosenFontOf(editor.store.get().layout, draftIn(editor))).toBe(page[1]?.key);
});

test("a handwriting face chosen sets new text a step larger than the text it's styled from; a page's font, at that text's size", () => {
  const editor = typingNewText();
  chooseFont(editor, "face:Caveat Bold", { widthOf: () => 100 });
  expect(draftIn(editor).style).toMatchObject({ font: "Caveat Bold", fontObject: null, size: 10 * HANDWRITING_STEP });
  const [serif] = fontChoicesOf(editor.store.get(), draftIn(editor)).page;
  chooseFont(editor, serif?.key ?? "", { widthOf: () => 100 });
  expect(draftIn(editor).style).toMatchObject({ font: "Times-Roman", size: 10 });
  expect(editor.store.get().announcement.text).toBe("Set in Times Roman.");
});
