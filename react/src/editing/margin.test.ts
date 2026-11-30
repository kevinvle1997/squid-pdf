import { describe, expect, test } from "vitest";
import { aSpan } from "../fixtures";
import { changedWordsIn, excerptsOf, inLine, noteOf, notePlaces } from "./margin";
import type { SpanReading } from "./project";

const changeAt = (id: string, y0: number): SpanReading => ({
  span: aSpan({ id, bbox: { x0: 72, y0, x1: 200, y1: y0 + 10 } }),
  text: "now",
  replaced: true,
  strategy: undefined,
  redacted: null,
});

test("a note sits level with its line, and one that would overlap the note above moves down", () => {
  const changes = [changeAt("low", 300), changeAt("top", 100), changeAt("close", 104)];
  expect(
    notePlaces(
      changes.map(({ span }) => span.bbox),
      18,
    ),
  ).toEqual([305, 105, 123]);
});

test("what a note shows of the original is the words changed, whole; the word beside words only added; else the whole line", () => {
  const line = "This agreement is made on 14 March 2026 between";
  expect(changedWordsIn(line, "This agreement is made on 2 April 2026 between")).toBe("14 March");
  expect(changedWordsIn(line, "This agreement is made on 14 Marching 2026 between")).toBe("March");
  expect(changedWordsIn("was here", "was here now")).toBe("here");
  expect(changedWordsIn("was here", "is there")).toBe("was here");
  expect(changedWordsIn("a 😀 b", "a 😁 b")).toBe("😀");
});

test("what a note shows of the change is the words changed and one either side, an ellipsis only where the line goes on", () => {
  const shown = (original: string, now: string) => {
    const { was, now: became, cut } = excerptsOf(original, now);
    return { was: inLine(was, cut), now: inLine(became, cut) };
  };
  const line = "white box. When you replace a line, the server removes the old glyphs";
  expect(shown(line, line.replace("replace", "replssace"))).toEqual({
    was: "… you replace a …",
    now: "… you replssace a …",
  });
  expect(shown("Paid on 14 March", "Paid on 2 April")).toEqual({ was: "… on 14 March", now: "… on 2 April" });
  expect(shown("one two three four five", "one two five")).toEqual({ was: "… two three four five", now: "… two five" });
  expect(shown("was  here", "is  here")).toEqual({ was: "was  here", now: "is  here" });
});

describe("what a note says", () => {
  test("a redaction of some words strikes only those, each run on its own, and says they're redacted", () => {
    const span = aSpan({ id: "s", text: "Card 4421 then 9918 ends" });
    const runs = [
      { start: 5, end: 9 },
      { start: 15, end: 19 },
    ];
    const redaction = { ...changeAt("s", 100), span, text: span.text, replaced: false, redacted: runs };
    expect(noteOf(redaction)).toEqual({
      label: "Undo: “4421 … 9918” is no longer redacted",
      struck: ["4421", "9918"],
      inserted: null,
      was: ["4421", "9918"],
      now: "Redacted",
      cut: { before: false, after: false },
    });
  });

  test("words only added are shown as added, not as the word kept beside them struck", () => {
    const change = {
      ...changeAt("s", 100),
      span: aSpan({ id: "s", text: "SERVICES AGREEMENT" }),
      text: "SERVICES AGREEMENT ✓",
    };
    expect(noteOf(change)).toMatchObject({ struck: ["AGREEMENT"], inserted: "✓" });
  });
});
