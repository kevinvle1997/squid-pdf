import { expect, test } from "vitest";
import type { SpanInfo } from "../api/types";
import { aFit, aFont, aSpan, SENTENCES } from "../fixtures";
import { mismatchesOf } from "./mismatches";

const fonts = new Map([["Times-Roman", aFont("Times-Roman")]]);
const atRest = (span: SpanInfo) => ({ span, verdict: span, missing: [] });
const turned = (id: string) => atRest(aSpan({ id, fidelity: "approximate", why: { code: "turned_text", params: {} } }));
const undrawable = (id: string, letters: string[]) =>
  atRest(aSpan({ id, fidelity: "approximate", why: { code: "undrawable_letters", params: { letters } } }));

test("places the file's own font won't match are grouped by why, the letters of every place named once, most places first", () => {
  const places = [undrawable("a", ["中"]), turned("b"), undrawable("c", ["中", "文"]), undrawable("d", [])];
  const mismatches = mismatchesOf(places, { fonts, sentences: SENTENCES });
  expect(mismatches.fonts).toEqual([]);
  expect(mismatches.reasons).toEqual([
    {
      key: "reason:undrawable_letters",
      code: "undrawable_letters",
      places: 3,
      sentence: "No font we have can draw 中 文 here, so an edit here leaves them out.",
    },
    { key: "reason:turned_text", code: "turned_text", places: 1, sentence: SENTENCES.approximate.turned_text },
  ]);
});

test("a change its own font lacks letters for is under its font, saying which", () => {
  const span = aSpan({ id: "a", fidelity: "approximate", why: { code: "turned_text", params: {} } });
  const verdict = aFit({ fidelity: "substitute", substitute: "Liberation Serif Regular" });
  const mismatches = mismatchesOf([{ span, verdict, missing: ["é", "ñ"] }], { fonts, sentences: SENTENCES });
  expect(mismatches.reasons).toEqual([]);
  expect(mismatches.fonts).toEqual([
    {
      key: "font:Times-Roman",
      name: "Times-Roman",
      places: 1,
      sentence: "no é or ñ in this font, so the line is drawn in our Liberation Serif Regular",
    },
  ]);
});
