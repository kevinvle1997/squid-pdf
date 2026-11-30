import { beforeEach, describe, expect, test, vi } from "vitest";
import { renderStrips } from "../api/client";
import type { Render } from "../api/types";
import { aBoldSentence, aDoc, SENTENCES } from "../fixtures";
import { createEditor, type Editor } from "./editor";
import { entriesOf } from "./history";
import { textIn } from "./project";
import { splitOrJoin, splitRefusalOf } from "./splitting";
import { edit, finish, spanDraftOf, typeIntoRuns } from "./typing";

vi.mock(import("../api/client"), async (original) => ({ ...(await original()), renderStrips: vi.fn() }));

// "Text is grouped into spans (one style)", in three runs: a split before "grouped" cuts the first at 8.
const DOC = aDoc(aBoldSentence());
const LINE = ["Text is grouped into ", "spans", " (one style)"];
const BEFORE_GROUPED = "Text is ".length;

let editor: Editor;

beforeEach(() => {
  vi.mocked(renderStrips)
    .mockReset()
    .mockReturnValue(new Promise<Render>(() => undefined));
  editor = createEditor(new File(["%PDF-"], "contract.pdf"), DOC, 2);
});

const edits = () => entriesOf(editor.store.get().history).map((entry) => entry.edit);
const draft = () => spanDraftOf(editor.store.get());
const shownLines = () => [...new Set(editor.store.get().layout.lines.values())].map((line) => line.id);

describe("splitting at the caret", () => {
  test("is forgotten as the field closes with nothing typed against it", () => {
    edit(editor, "before", null);
    splitOrJoin(editor, BEFORE_GROUPED);
    finish(editor, true);
    expect(edits()).toEqual([]);
    expect(editor.store.get().layout.parts.size).toBe(0);
    expect(shownLines()).toEqual(["before"]);
  });

  test("keeps the side holding what's changed, wherever the caret is", () => {
    edit(editor, "before", null);
    typeIntoRuns(editor, [LINE[0] ?? "", "spans", " (one styles)"]);
    expect(splitOrJoin(editor, BEFORE_GROUPED)).toBe(0);
    expect(draft()?.runs).toEqual(["grouped into ", "spans", " (one styles)"]);
  });

  test("among changed words, or at the line's end, says why it can't be, and leaves them as they were", () => {
    edit(editor, "before", null);
    const words = ["Text was grouped into ", "spans", " (one styles)"];
    typeIntoRuns(editor, words);
    expect(splitOrJoin(editor, "Text was ".length)).toBeNull();
    expect(draft()?.runs).toEqual(words);
    expect(splitRefusalOf(editor.store.get())).toBe(SENTENCES.split_changed);
    typeIntoRuns(editor, LINE);
    expect(splitRefusalOf(editor.store.get())).toBeNull();
    expect(splitOrJoin(editor, LINE.join("").length)).toBeNull();
    expect(splitRefusalOf(editor.store.get())).toBe(SENTENCES.split_cant_here);
  });
});

test("text already changed, split and typed over again on the side holding the change, keeps both as that side's one change", () => {
  const changed = ["Text is grouped into ", "spans", " (one style!)"];
  edit(editor, "before", null);
  typeIntoRuns(editor, changed);
  finish(editor, true);
  edit(editor, "before", null);
  splitOrJoin(editor, BEFORE_GROUPED);
  typeIntoRuns(editor, ["sorted into ", "spans", " (one style!)"]);
  finish(editor, true);
  expect(edits()).toHaveLength(2);
  const { reading, layout } = editor.store.get();
  expect(layout.ordered.map((span) => textIn(reading, span)).join("")).toBe("Text is sorted into spans (one style!)");
});
