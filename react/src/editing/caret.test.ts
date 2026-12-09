import { expect, test } from "vitest";
import { halfWideGlyphs } from "../fixtures";
import { letterAt, selectionAcross, selectionAt } from "./caret";

const glyphs = halfWideGlyphs("abcdefghijklmnopqrstuvwxyz ");
const TEN_PT = { size: 10, horizontal_scale: 1, letter_spacing_em: 0, word_spacing_em: 0 };

test("a click's caret goes in the gap nearest it, a double tap selects the word, and a letter outside the basic plane counts two units", () => {
  const caretAt = (atPt: number) => selectionAt("was here", { atPt, selects: "caret" }, { glyphs, span: TEN_PT });
  expect([caretAt(2), caretAt(3), caretAt(22), caretAt(400)]).toEqual([
    [0, 0],
    [1, 1],
    [4, 4],
    [8, 8],
  ]);
  expect(selectionAt("was here", { atPt: 22, selects: "word" }, { glyphs, span: TEN_PT })).toEqual([4, 8]);
  expect(letterAt("𝒳𝒳 ab", 7, { glyphs: { 𝒳: 500, " ": 500 }, span: TEN_PT })).toBe(2);
});

test("in a line of runs, the caret is counted across the line, and a double tap selects across the runs' words", () => {
  const runs = [
    { startPt: 0, text: "was ", glyphs, span: TEN_PT },
    { startPt: 20, text: "bold", glyphs, span: TEN_PT },
    { startPt: 45, text: " here", glyphs, span: TEN_PT },
  ];
  expect(selectionAcross(runs, { atPt: 31, selects: "caret" })).toEqual([6, 6]);
  expect(selectionAcross(runs, { atPt: 42, selects: "caret" })).toEqual([8, 8]);
  expect(selectionAcross(runs, { atPt: 22, selects: "word" })).toEqual([4, 8]);
});
