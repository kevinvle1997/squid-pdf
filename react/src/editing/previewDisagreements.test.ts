import { expect, test } from "vitest";
import type { Edit } from "../api/types";
import { aDoc, aFit, aFont, aRedact, aReplace, aSkipped, aSpan, aSpanNotice, halfWideGlyphs, RULES } from "../fixtures";
import { EMPTY_HISTORY, entriesOf, historyReducer } from "./history";
import { disagreementsAfter, NO_DISAGREEMENTS, type PreviewDisagreement } from "./previewDisagreements";
import { project, type Reading } from "./project";
import { type Drawn, NOTHING_DRAWN } from "./render";

const ONE = aSpan({ id: "one", page: 0 });
const TWO = aSpan({ id: "two", page: 1 });
const TIMES = aFont("Times-Roman", { glyphs: halfWideGlyphs("wasonetu ") });
const FONTS = new Map([[TIMES.name, TIMES]]);

const readingOf = (...edits: Edit[]) =>
  project(aDoc({ spans: [ONE, TWO] }), entriesOf(historyReducer(EMPTY_HISTORY, { kind: "add", edits })));

function drawnOf(reading: Reading, pages: number[], reply: Partial<Drawn> = {}): Drawn {
  return { ...NOTHING_DRAWN, from: new Map(pages.map((page) => [page, reading])), ...reply };
}

const judged = (disagreements: ReadonlyMap<number, PreviewDisagreement> = NO_DISAGREEMENTS) => ({
  layout: { fonts: FONTS, spans: new Map(), lines: new Map() },
  rules: RULES,
  disagreements,
});

const fits = (fit: Parameters<typeof aFit>[0]) => new Map([[0, { one: aFit({ delta_pt: -12, ...fit }) }]]);
const replaced = readingOf(aReplace(ONE.id));

type Case = { what: string; reading: Reading; reply: Partial<Drawn>; pulsing: string[] };
const CASES: Case[] = [
  {
    what: "letters the server found lacking pulse",
    reading: replaced,
    reply: { fits: fits({ missing: ["n"] }) },
    pulsing: ["one"],
  },
  {
    what: "a notice naming the span pulses: the browser never foresees one",
    reading: replaced,
    reply: { fits: fits({}), notices: new Map([[0, [aSpanNotice("went in otherwise", "one")]]]) },
    pulsing: ["one"],
  },
  {
    what: "a way out drawn other than the one asked pulses",
    reading: readingOf(aReplace(ONE.id, "now", { strategy: "shrink" })),
    reply: { fits: fits({ strategy: "as-is" }) },
    pulsing: ["one"],
  },
  {
    what: "a verdict other than the one worked out as it was typed pulses",
    reading: replaced,
    reply: { fits: fits({ fidelity: "substitute", substitute: "Liberation Serif Regular" }) },
    pulsing: ["one"],
  },
  {
    what: "a redaction never pulses: it previews bare, as it's drawn",
    reading: readingOf(aRedact(ONE.id)),
    reply: { skipped: [aSkipped(0, "left out")] },
    pulsing: [],
  },
];

test.each(CASES)("$what", ({ reading, reply, pulsing }) => {
  const disagreements = disagreementsAfter(NOTHING_DRAWN, drawnOf(reading, [0], reply), judged());
  expect([...(disagreements.get(0)?.spanIds ?? [])]).toEqual(pulsing);
});

test("a page the landing didn't draw keeps its pulse, and a span that disagrees again pulses again", () => {
  const lacking = (spanId: string) => ({ [spanId]: aFit({ delta_pt: -12, missing: ["n"] }) });
  const first = readingOf(aReplace(ONE.id), aReplace(TWO.id));
  const both = drawnOf(first, [0, 1], {
    fits: new Map([
      [0, lacking("one")],
      [1, lacking("two")],
    ]),
  });
  const once = disagreementsAfter(NOTHING_DRAWN, both, judged());
  const next = readingOf(aReplace(ONE.id, "nous"), aReplace(TWO.id));
  const twice = disagreementsAfter(
    both,
    {
      ...both,
      from: new Map([
        [0, next],
        [1, first],
      ]),
    },
    judged(once),
  );

  expect(once.get(0)?.count).toBe(1);
  expect(twice.get(0)?.count).toBe(2);
  expect(twice.get(1)).toBe(once.get(1));
});
