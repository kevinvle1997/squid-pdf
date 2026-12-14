import { beforeEach, describe, expect, test, vi } from "vitest";
import shared from "../../../tests/editing/redacted_words_cases.json";
import { renderStrips } from "../api/client";
import type { Render } from "../api/types";
import { aBoldSentence, aDoc, aRedact, aRedaction, aSpan, PSEUDO_SENTENCES, SENTENCES } from "../fixtures";
import { createEditor, type Editor, undo } from "./editor";
import {
  editAnyway,
  redact,
  redactedBoxes,
  redactedSentences,
  takesSelection,
  wordsAround,
  wordsSelected,
} from "./redaction";
import { edit, typeInto } from "./typing";
import { fill } from "./words";

vi.mock(import("../api/client"), async (original) => ({ ...(await original()), renderStrips: vi.fn() }));

const DOC = aDoc({
  sentences: PSEUDO_SENTENCES,
  spans: [
    aSpan({ id: "name", text: "John Smith" }),
    aSpan({ id: "other", text: "Acme" }),
    aSpan({ id: "card", text: "Card 4421 then 9918" }),
  ],
});

let editor: Editor;

beforeEach(() => {
  vi.mocked(renderStrips)
    .mockReset()
    .mockReturnValue(new Promise<Render>(() => undefined));
  editor = createEditor(new File(["%PDF-"], "contract.pdf"), DOC, 2);
});

function redactCardWords(selected: [number, number]) {
  edit(editor, "card", null);
  redact(editor, null, { selected });
}

describe("redacting some words of a span", () => {
  test.each(shared.widened)("a range takes whole words as the server widens one: $what", ({ text, range, widened }) => {
    expect(wordsAround(text, [range[0] ?? 0, range[1] ?? 0])).toEqual(widened);
  });

  test("a run is drawn where the server's check found its letters, however its line is turned; until then, across it", () => {
    const span = aSpan({ id: "card", text: "Card 4421 then 9918", bbox: { x0: 72, y0: 100, x1: 167, y1: 112 } });
    const ranges = [
      { start: 5, end: 9 },
      { start: 15, end: 19 },
    ];
    const up = { x0: 60, y0: 40, x1: 72, y1: 60 };
    const redaction = aRedaction({ runs: [{ range: [5, 9], box: up }] });

    const [first, second] = redactedBoxes(span, { ranges, glyphs: undefined, redaction });

    expect(first).toEqual(up);
    expect(second).toEqual({ ...span.bbox, x0: 72 + (15 / 19) * 95, x1: 167 });
    const turned = aSpan({ id: "card", text: "Card 4421", turned: true, bbox: { x0: 60, y0: 20, x1: 72, y1: 80 } });
    const notYet = redactedBoxes(turned, { ranges: [{ start: 5, end: 9 }], glyphs: undefined, redaction: undefined });
    expect(notYet).toEqual([turned.bbox]);
  });

  test("each run is a whole sentence, the sentences joined as sentences are, not as a line's parts", () => {
    const ranges = [
      { start: 5, end: 9 },
      { start: 15, end: 19 },
    ];
    const sentence = redactedSentences(SENTENCES, { text: "Card 4421 then 9918", ranges });
    const each = [fill(SENTENCES.redacted, { text: "4421" }), fill(SENTENCES.redacted, { text: "9918" })];
    expect(sentence).toBe(each.join(SENTENCES.join_sentences));
    expect(sentence).not.toContain(SENTENCES.join_parts);
  });

  test("a selection is in the field's units, and what it takes in code points, as the server counts", () => {
    expect(wordsSelected("\u{1D400}x 4421", [4, 6])).toEqual([3, 7]);
  });

  test("the key is the redaction's only over words the field reads as the page does", () => {
    edit(editor, "card", null);
    expect(takesSelection(editor.store.get(), [6, 8])).toBe(true);
    expect(takesSelection(editor.store.get(), [4, 5])).toBe(false);
    typeInto(editor, "Card 4421 then 9919");
    expect(takesSelection(editor.store.get(), [6, 8])).toBe(false);
  });

  test("with every word selected, or over words typed, the whole span is redacted", () => {
    redactCardWords([0, 19]);
    expect(editor.store.get().reading.edits).toEqual([aRedact("card")]);
    undo(editor);
    edit(editor, "card", null);
    typeInto(editor, "Card 4421 then 9919");
    redact(editor, null, { selected: [5, 9] });
    expect(editor.store.get().reading.edits).toEqual([aRedact("card")]);
  });

  test("more words are a redaction of their own; words redacted already add none, and are said to be", () => {
    redactCardWords([5, 9]);
    redactCardWords([15, 19]);
    redactCardWords([6, 7]);
    const { reading, announcement } = editor.store.get();
    expect(announcement.text).toBe(fill(PSEUDO_SENTENCES.already_redacted, { text: "4421" }));
    expect(reading.edits).toEqual([aRedact("card", { range: [5, 9] }), aRedact("card", { range: [15, 19] })]);
    expect(reading.spans.get("card")?.redacted).toEqual([
      { start: 5, end: 9 },
      { start: 15, end: 19 },
    ]);
  });
});

describe("editing a span with some words redacted", () => {
  test("opens to select more; typing asks first, the field shut, and Edit anyway types what was typed, the caret where it was", () => {
    redactCardWords([5, 9]);
    edit(editor, "card", null);
    expect(editor.store.get().draft).toMatchObject({ spanId: "card", text: "Card 4421 then 9918" });

    typeInto(editor, "Card 4421 then 9918!", { caret: 20 });

    const asked = editor.store.get();
    expect(asked.draft).toBeNull();
    expect(asked.reading.edits).toEqual([aRedact("card", { range: [5, 9] })]);
    expect(asked.unredacting).toEqual({
      spanId: "card",
      press: null,
      typed: { text: "Card 4421 then 9918!", runs: null, caret: 20 },
    });
    expect(asked.announcement.text).toBe(PSEUDO_SENTENCES.undo_redacted_words);

    editAnyway(editor);

    const state = editor.store.get();
    expect(state.reading.edits).toEqual([]);
    expect(state.draft).toMatchObject({ spanId: "card", text: "Card 4421 then 9918!", caret: 20 });
  });
});

describe("redacting a line of several runs", () => {
  const line = aBoldSentence();

  beforeEach(() => {
    editor = createEditor(new File(["%PDF-"], "contract.pdf"), aDoc({ ...line, sentences: PSEUDO_SENTENCES }), 2);
  });

  test("words selected across two runs are a redaction of each span they reach, all of one where they take all of it", () => {
    edit(editor, "before", null);
    redact(editor, null, { selected: [16, 26] });
    expect(editor.store.get().reading.edits).toEqual([aRedact("before", { range: [16, 20] }), aRedact("bold")]);
    expect(editor.store.get().focusTo).toEqual({ spanId: "before" });
  });

  test("a span taken whole is said by its words, without the spaces at its ends", () => {
    const [, , after] = line.spans;
    const text = after?.text ?? "";
    const sentence = redactedSentences(SENTENCES, { text, ranges: [{ start: 0, end: text.length }] });
    expect(sentence).toBe(fill(SENTENCES.redacted, { text: "(one style)" }));
  });

  test("with nothing selected, Redact takes all of the line, a span at a time, and Edit anyway opens the line again", () => {
    redact(editor, "before");
    expect(editor.store.get().reading.edits).toEqual([aRedact("before"), aRedact("bold"), aRedact("after")]);
    edit(editor, "bold", null);
    editAnyway(editor);
    expect(editor.store.get().reading.edits).toEqual([]);
    expect(editor.store.get().draft).toMatchObject({ spanId: "before", runs: line.spans.map(({ text }) => text) });
  });
});
