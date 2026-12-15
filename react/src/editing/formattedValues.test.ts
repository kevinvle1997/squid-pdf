import { beforeAll, describe, expect, test } from "vitest";
import { learnDateLanguages } from "./dateNames";
import { type DateReading, type DateValue, dateReadingOf, withDate } from "./dates";
import { caretValueIn, editableValueIn, formattedValuesIn, heldThrough, sameValue } from "./formattedValues";

beforeAll(() => learnDateLanguages());

function readingOf(...texts: string[]): DateReading {
  return dateReadingOf(texts, { readerLanguages: ["en-US"] });
}

function dateIn(text: string, dates = readingOf(text)): DateValue {
  const [value, ...more] = formattedValuesIn(text, { dates });
  if (value?.kind !== "date" || more.length > 0) throw new Error(`not one date: ${text}`);
  return value;
}

describe("a date", () => {
  test("is found inside a sentence, its own letters only, and written back as the page wrote it", () => {
    const text = "Due 14 March 2026, net 30";
    const date = dateIn(text);
    expect(text.slice(date.start, date.end)).toBe("14 March 2026");
    expect(date.date).toEqual({ year: 2026, month: 3, day: 14 });
    expect(withDate(text, date, { year: 2026, month: 4, day: 2 })).toBe("Due 2 April 2026, net 30");
  });

  test("keeps its language and its marks, whatever the reader's: German, CJK, ordinals", () => {
    const german = dateIn("14. März 2026", readingOf("14. März 2026", "1. Februar 2026", "24. Dezember 2025"));
    expect(withDate("14. März 2026", german, { year: 2026, month: 2, day: 3 })).toBe("3. Februar 2026");
    for (const [text, written] of [
      ["期限 2026年3月14日(土)", "期限 2026年4月2日(木)"],
      ["기한 2026년 3월 14일", "기한 2026년 4월 2일"],
      ["Due 14th March 2026, net 30", "Due 2nd April 2026, net 30"],
      ["Payé le 1er mars 2026", "Payé le 2 avril 2026"],
    ] as const) {
      expect(withDate(text, dateIn(text), { year: 2026, month: 4, day: 2 })).toBe(written);
    }
  });

  test("written in numbers that read both ways offers nothing alone, and is read day first beside one past 12", () => {
    expect(formattedValuesIn("03/04/2026", { dates: readingOf("03/04/2026") })).toEqual([]);
    const date = dateIn("03/04/2026", readingOf("03/04/2026", "Signed 25/12/2026"));
    expect(date.date).toEqual({ year: 2026, month: 4, day: 3 });
    expect(withDate("03/04/2026", date, { year: 2026, month: 5, day: 9 })).toBe("09/05/2026");
  });
});

describe("the value an editor opens on", () => {
  test("is the one held, though the press landed on another; else the one pressed; an email has no editor", () => {
    const text = "Due 14 March 2026, total 1.250,00 €";
    const dates = readingOf(text);
    const held = { kind: "amount", start: text.indexOf("1.250"), end: text.length } as const;
    expect(editableValueIn(text, { dates, at: text.indexOf("March"), held: null })?.kind).toBe("date");
    expect(editableValueIn(text, { dates, at: text.indexOf("March"), held })?.kind).toBe("amount");
    expect(editableValueIn("Due 14 March 2026, total", { dates, at: undefined, held })?.kind).toBe("date");
    expect(editableValueIn("Write to anna@halde.de", { dates, at: 12, held: null })).toBeUndefined();
  });

  test("from the keyboard is the one the caret is in, so each can be reached; in the one shown, or in none, the one shown", () => {
    const text = "From 1 April 2026 to 30 September 2026, total 1.250,00 €";
    const dates = readingOf(text);
    const shown = editableValueIn(text, { dates, at: undefined, held: null });
    if (shown === undefined) throw new Error("no value");
    expect(text.slice(shown.start, shown.end)).toBe("1 April 2026");
    const second = caretValueIn(text, { dates, caret: text.indexOf("September"), shown });
    expect(text.slice(second.start, second.end)).toBe("30 September 2026");
    expect(caretValueIn(text, { dates, caret: text.length, shown }).kind).toBe("amount");
    expect(caretValueIn(text, { dates, caret: text.indexOf("April"), shown })).toBe(shown);
    expect(caretValueIn(text, { dates, caret: text.indexOf("total"), shown })).toBe(shown);
  });

  test("read again from the same words is the same value; moved along its line, or another day, it's another", () => {
    const text = "Due 14 March 2026, net 30";
    expect(sameValue(dateIn(text), dateIn(text))).toBe(true);
    expect(sameValue(dateIn(text), dateIn(`${text} days`))).toBe(true);
    expect(sameValue(dateIn(text), dateIn(`Now ${text}`))).toBe(false);
    expect(sameValue(dateIn(text), dateIn(text.replace("14", "15")))).toBe(false);
  });

  test("held, moves with the words either side of a change, however far a paste or a deletion takes it", () => {
    const text = "Due 14 March 2026, total 1.250,00 €";
    const held = { kind: "amount", start: text.indexOf("1.250"), end: text.length } as const;
    const pasted = `INVOICE NUMBER ABCDEFGHIJKLMNOP: ${text}`;
    expect(heldThrough(held, { before: text, after: pasted })).toEqual({ ...held, start: 58, end: 68 });
    const longer = "Due 14 March 2026, total amount payable now 1.250,00 €";
    const fromLonger = { kind: "amount", start: longer.indexOf("1.250"), end: longer.length } as const;
    expect(heldThrough(fromLonger, { before: longer, after: text })).toEqual(held);
    expect(heldThrough(held, { before: text, after: text.replace("1.250,00", "980,5") })).toEqual({ ...held, end: 32 });
  });
});
