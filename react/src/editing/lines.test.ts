import { expect, test } from "vitest";
import { aDoc, aSpan } from "../fixtures";
import { deletedBy, linesBySpan, runsEdited, runTypedInto } from "./lines";

test("each span of a line finds the one line, its spans left to right, the box they make and its room", () => {
  const before = aSpan({ id: "before", text: "Text is grouped into ", bbox: { x0: 72, y0: 100, x1: 160, y1: 112 } });
  const bold = aSpan({ id: "bold", text: "spans", font: "Times-Bold", bbox: { x0: 160, y0: 99, x1: 186, y1: 112 } });
  const after = aSpan({ id: "after", text: " (one style)", bbox: { x0: 186, y0: 100, x1: 240, y1: 113 } });
  const heading = aSpan({ id: "heading", text: "Spans", bbox: { x0: 72, y0: 60, x1: 120, y1: 76 } });
  const doc = aDoc({
    spans: [heading, before, bold, after],
    lines: [{ span_ids: ["before", "bold", "after"], room_pt: 30 }],
  });
  const lines = linesBySpan(doc);
  const line = lines.get("bold");
  expect(line).toEqual({
    id: "before",
    spans: [before, bold, after],
    bbox: { x0: 72, y0: 99, x1: 240, y1: 113 },
    roomPt: 30,
  });
  expect(lines.get("after")).toBe(line);
  expect(lines.has("heading")).toBe(false);
  expect(linesBySpan({ ...doc, lines: [{ span_ids: ["before", "gone"], room_pt: 0 }] }).size).toBe(0);
});

test("a range typed over across runs comes out of each, what replaces it in the run it starts in; an emptied run is passed over", () => {
  const runs = ["Text is grouped into ", "spans", " (one style)"];
  expect(runsEdited(runs, { start: 16, end: 30, typed: "by" })).toEqual(["Text is grouped by", "", "e style)"]);
  const emptied = ["Text is grouped into ", "", " (one style)"];
  expect(runTypedInto(emptied, 21)).toBe(0);
  expect(runsEdited(["", "", ""], { start: 0, end: 0, typed: "new" })).toEqual(["new", "", ""]);
});

test("a whole line typed over itself changes only the letters that differ, so every run keeps its own", () => {
  const runs = ["☐", " I agree  ", "☐", " Send me the newsletter  ", "☒", " Renewal"];
  const line = runs.join("");
  const typed = line.replace("newsletter", "bulletin");
  const edited = runsEdited(runs, { start: 0, end: line.length, typed });
  expect(edited).toEqual(["☐", " I agree  ", "☐", " Send me the bulletin  ", "☒", " Renewal"]);
  expect(runsEdited(runs, { start: 0, end: line.length, typed: line })).toEqual(runs);
  expect(runsEdited(["ab", "cd"], { start: 1, end: 3, typed: "bX" })).toEqual(["abX", "d"]);
  expect(runsEdited(["😀", "x"], { start: 0, end: 3, typed: "😁x" })).toEqual(["😁", "x"]);
});

test("a delete with only a caret takes the letter, the word or the line before or after it; a selection, itself", () => {
  const text = "Text is grouped into spans";
  expect(deletedBy("deleteContentBackward", text, [26, 26])).toEqual([25, 26]);
  expect(deletedBy("deleteContentForward", text, [0, 0])).toEqual([0, 1]);
  expect(deletedBy("deleteWordBackward", text, [21, 21])).toEqual([16, 21]);
  expect(deletedBy("deleteWordForward", text, [15, 15])).toEqual([15, 20]);
  expect(deletedBy("deleteSoftLineBackward", text, [8, 8])).toEqual([0, 8]);
  expect(deletedBy("deleteHardLineForward", text, [8, 8])).toEqual([8, 26]);
  expect(deletedBy("deleteContentBackward", text, [5, 7])).toEqual([5, 7]);
  expect(deletedBy("deleteContentBackward", "a 😀", [4, 4])).toEqual([2, 4]);
});
