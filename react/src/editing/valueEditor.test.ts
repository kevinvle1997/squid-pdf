import { beforeAll, describe, expect, test, vi } from "vitest";
import type { Render, SpanInfo } from "../api/types";
import { aDoc, aFont, aSpan, halfWideGlyphs, SENTENCES } from "../fixtures";
import { learnDateLanguages } from "./dateNames";
import { type CalendarDay, dateReadingOf, datesIn } from "./dates";
import { createEditor } from "./editor";
import { editableValueIn } from "./formattedValues";
import { edit, spanDraftOf, typeInto } from "./typing";
import { chooseDate, markedDays, openValueEditor, type TypeOver } from "./valueEditor";
import { fill } from "./words";

vi.mock(import("../api/client"), async (original) => ({
  ...(await original()),
  renderStrips: vi.fn(() => new Promise<Render>(() => undefined)),
}));

beforeAll(() => learnDateLanguages());

function editorEditing(span: SpanInfo, glyphs: Record<string, number>) {
  const doc = aDoc({ spans: [span], fonts: [aFont("Times-Roman", { glyphs })] });
  const editor = createEditor(new File(["%PDF-"], "invoice.pdf"), doc, 2);
  edit(editor, span.id, null);
  return editor;
}

function dateIn(text: string, original: string) {
  const [date] = datesIn(text, dateReadingOf([original], { readerLanguages: ["en"] }));
  if (date === undefined) throw new Error("no date");
  return date;
}

describe("a day in the calendar", () => {
  test("names only the letters its own date adds, beside one the line lacks already", () => {
    const words = "Due 14 March 2026";
    const editor = editorEditing(aSpan({ id: "due", text: words, room_pt: 400 }), halfWideGlyphs(words));
    const typed = "Dué 14 March 2026";
    typeInto(editor, typed);
    const marked = markedDays(editor.store.get(), { value: dateIn(typed, words), text: typed, year: 2026, month: 3 });
    expect(marked.get(17)).toBe(fill(SENTENCES.not_in_font, { chars: ["7"] }));
    expect(marked.has(14)).toBe(false);
  });

  test("is marked for a date its own month can't fit in the line, not for a line long before it", () => {
    const words = "Due 14 May 2026";
    const glyphs = halfWideGlyphs(`${words}abcdefghijklmnopqrstuvwxyzJFMASOND0123456789 `);
    const editor = editorEditing(aSpan({ id: "due", text: words, room_pt: 12 }), glyphs);
    const date = dateIn(words, words);
    expect(markedDays(editor.store.get(), { value: date, text: words, year: 2026, month: 9 }).get(14)).toMatch(/\d+/);
    expect(markedDays(editor.store.get(), { value: date, text: words, year: 2026, month: 6 }).size).toBe(0);
    const long = "Due without fail and in full 14 May 2026";
    typeInto(editor, long);
    const later = dateIn(long, words);
    expect(markedDays(editor.store.get(), { value: later, text: long, year: 2026, month: 9 }).size).toBe(0);
  });
});

describe("a date chosen twice in one edit", () => {
  async function editing(words: string) {
    const editor = editorEditing(aSpan({ id: "s", text: words, room_pt: 400 }), halfWideGlyphs(words));
    await vi.waitFor(() => expect(editor.store.get().dates).not.toBeNull());
    const choose = (date: CalendarDay, typeOver?: TypeOver) => {
      const state = editor.store.get();
      const held = spanDraftOf(state)?.value ?? null;
      const value = editableValueIn(spanDraftOf(state)?.text ?? "", { dates: state.dates, at: undefined, held });
      if (value?.kind !== "date" || !openValueEditor(editor, value)) throw new Error("no date");
      chooseDate(editor, value, { date, typeOver });
      return spanDraftOf(editor.store.get())?.text;
    };
    return { editor, choose };
  }

  test("keeps the form it was opened with: a French first of the month is “1er” again", async () => {
    const { choose } = await editing("Payé le 1er mars 2026");
    expect(choose({ year: 2026, month: 4, day: 2 })).toBe("Payé le 2 avril 2026");
    expect(choose({ year: 2026, month: 4, day: 1 })).toBe("Payé le 1er avril 2026");
  });

  test("typed in by the field itself, keeps the form it was opened with all the same, and closes its editor", async () => {
    const { editor, choose } = await editing("Payé le 1er mars 2026");
    const typeOver = (text: string) => {
      typeInto(editor, text);
      return true;
    };
    expect(choose({ year: 2026, month: 4, day: 2 }, typeOver)).toBe("Payé le 2 avril 2026");
    expect(spanDraftOf(editor.store.get())?.valueEditorOpen).toBe(false);
    expect(choose({ year: 2026, month: 4, day: 1 }, typeOver)).toBe("Payé le 1er avril 2026");
  });

  test("written over by hand between the two, takes the form typed", async () => {
    const { editor, choose } = await editing("Due 14 March 2026");
    choose({ year: 2026, month: 3, day: 16 });
    typeInto(editor, "Due Monday, 16 March 2026");
    expect(choose({ year: 2026, month: 3, day: 17 })).toBe("Due Tuesday, 17 March 2026");
  });
});
