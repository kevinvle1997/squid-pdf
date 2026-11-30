import { expect, test } from "vitest";
import { aFont, aSpan, SENTENCES as sentences } from "../fixtures";
import { editNote } from "./marks";
import { shortWarningOf } from "./verdicts";

const substitutedFont = aFont("Arial", {
  substitute: "Liberation Sans Regular",
  same_widths: false,
  why: "Not embedded.",
});
const substituted = aSpan({
  id: "s2",
  font: "Arial",
  fidelity: "substitute",
  substitute: "Liberation Sans Regular",
  in_file: false,
});

test("as typing starts, a similar font is warned, saying whether its widths are the original's", () => {
  const sameWidths = { ...substituted, same_widths: true };
  expect(editNote(substituted, { verdict: substituted, font: substitutedFont, sentences, muted: false })).toEqual({
    warn: true,
    sentence: "Edits here use Liberation Sans Regular, which may be a different width from the original.",
    why: "Not embedded.",
  });
  expect(editNote(sameWidths, { verdict: sameWidths, font: substitutedFont, sentences, muted: false })).toEqual({
    warn: true,
    sentence: "Edits here use Liberation Sans Regular, whose letters are the same width as the original's.",
    why: "Not embedded.",
  });
});

test("the span's own fidelity is what's told, not its font's first span's", () => {
  const own = aSpan({ id: "s1" });
  expect(editNote(substituted, { verdict: substituted, font: aFont("Arial"), sentences, muted: false })).toEqual({
    warn: true,
    sentence: "Edits here use Liberation Sans Regular, which may be a different width from the original.",
    why: null,
  });
  expect(editNote(own, { verdict: own, font: substitutedFont, sentences, muted: false })).toBeNull();
  expect(shortWarningOf(own)).toBeNull();
});
