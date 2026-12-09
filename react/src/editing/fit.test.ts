import { describe, expect, test } from "vitest";
import shared from "../../../tests/editing/fit_cases.json";
import type { Strategy } from "../api/types";
import { aFont, aSpan, halfWideGlyphs, RULES, SENTENCES as sentences } from "../fixtures";
import { fitOf, lineWidthPt, missingIn, optionsFor, runsLaidOut, settingOf, troublesOf, wayDrawn } from "./fit";
import { rulesFor } from "./lines";
import { fill } from "./words";

const HALF = 500;
const glyphs = {
  ...halfWideGlyphs("abcdefghijklmnopqrstuvwxyz0123456789 "),
  ".": 300,
};
const font = aFont("Times-Roman", { glyphs });
const TROUBLE_WORDING = {
  rules: RULES,
  sentences,
  drawing: { face: "Liberation Serif Regular", switched: [], leftOut: [] },
};

test("a missing letter is named once, a space the font has none of is one, and one typed in pieces is the whole letter", () => {
  expect(missingIn("é é ö", glyphs)).toEqual(["é", "ö"]);
  // `glyphs` has a plain space wherever the server draws one: one absent, or an unmapped no-break space, is missing.
  expect(missingIn("a a", { a: HALF, "\u00a0": HALF })).toEqual([" "]);
  expect(missingIn("a\u00a0a", { a: HALF, " ": HALF })).toEqual(["\u00a0"]);
  const keptWhole = { ...glyphs, C: HALF, Z: HALF, é: HALF, ü: HALF };
  const inPieces = "Café in Zürich".normalize("NFD");
  expect(missingIn(inPieces, keptWhole)).toEqual([]);
  expect(missingIn(inPieces, glyphs)).toEqual(["C", "é", "Z", "ü"]);
});

test("a span's letter spacing sets each letter that much further, as the server measures it", () => {
  const spaced = aSpan({ id: "s", text: "abcdefghij", size: 10, letter_spacing_em: 0.1 });
  expect(fitOf(spaced, { font, text: "abcdefghijkl", rules: RULES }).deltaPt).toBe(12);
});

test("a span's word spacing sets each word that much further, as the server measures it", () => {
  const spaced = aSpan({ id: "s", text: "abcd", size: 10, word_spacing_em: 0.2 });
  expect(fitOf(spaced, { font, text: "ab cd", rules: RULES }).deltaPt).toBe(7);
});

test("a way out is drawn only while it's offered, else the line as typed, as the server draws it", () => {
  const long = aSpan({ id: "s2", text: "abcdefghijklmnopqrst", bbox: { x0: 0, y0: 0, x1: 100, y1: 12 } });
  const text = "abcdefghijklmnopqrstu";
  const fit = fitOf(long, { font, text, rules: RULES });
  expect(wayDrawn("shrink", fit)).toBe("shrink");
  expect(wayDrawn(undefined, fit)).toBe("as-is");
  expect(wayDrawn("condense", { options: ["as-is"] })).toBe("as-is");
  expect(settingOf(long, { font: undefined, text, asked: "shrink", rules: RULES })).toEqual({
    way: "as-is",
    size: 1,
    scaleX: 1,
    offered: [],
  });
});

describe("a line is too long only past its room, as the server says", () => {
  test.each(shared.cases)("$what", ({ original_pt, delta_pt, room_pt, too_long_percent, options }) => {
    const fit = { originalPt: original_pt, deltaPt: delta_pt, roomPt: room_pt, missing: [], options: [] };
    const expected = too_long_percent === null ? [] : [fill(sentences.too_long, { percent: String(too_long_percent) })];
    expect(troublesOf(fit, { ...TROUBLE_WORDING, rules: shared.rules })).toEqual(expected);
    expect(optionsFor(delta_pt, { originalPt: original_pt, roomPt: room_pt, rules: shared.rules })).toEqual(options);
  });
});

describe("a line is as wide as the server sets it, on its own cases", () => {
  test.each(shared.widths)("$what", ({ text, glyphs, width_pt, ...span }) => {
    expect(lineWidthPt(span, text, glyphs)).toBeCloseTo(width_pt, 4);
  });
});

describe("a line edited as one, on the server's own cases", () => {
  test.each(shared.line_cases)("$what", (line) => {
    const runs = line.runs.map((run) => ({
      x: run.x,
      originalPt: run.original_pt,
      typedPt: run.typed_pt,
      changed: run.changed,
    }));
    // A line ending at a split goes by no tolerance, as `rulesFor` gives it.
    const rules = rulesFor({ atSplit: "at_split" in line && line.at_split === true }, shared.rules);
    const laidOut = runsLaidOut(runs, { roomPt: line.room_pt, asked: line.strategy as Strategy, rules });
    expect([laidOut.fit.originalPt, laidOut.fit.deltaPt, laidOut.fit.options]).toEqual([
      line.original_pt,
      line.delta_pt,
      line.options,
    ]);
    const percent = line.too_long_percent;
    const expected = percent === null ? [] : [fill(sentences.too_long, { percent: String(percent) })];
    expect(troublesOf(laidOut.fit, { ...TROUBLE_WORDING, rules })).toEqual(expected);
    expect(laidOut.starts.map((start) => start.toFixed(4))).toEqual(line.starts.map((start) => start.toFixed(4)));
  });
});
