import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { renderStrips } from "../api/client";
import type { FitInfo, Render, SpanInfo } from "../api/types";
import { aDoc, aFit, aFont, aRedact, aReplace, aSpan, halfWideGlyphs, PSEUDO_SENTENCES } from "../fixtures";
import { FIND_DELAY_MS } from "./constants";
import { change, createEditor, type Editor, type EditorState, layoutOf, undo } from "./editor";
import {
  changeAll,
  countSentence,
  countShown,
  drawnWidthOf,
  findCount,
  matchesAcross,
  openFind,
  placeAt,
  stepFind,
  tintsOn,
  typeQuery,
  typeReplacement,
} from "./find";
import type { LineScale } from "./fit";
import { matchesIn } from "./matching";
import { edit, finish, troublesIn, typeInto, typeIntoRuns } from "./typing";
import { shortWarningOf } from "./verdicts";

vi.mock(import("../api/client"), async (original) => ({ ...(await original()), renderStrips: vi.fn() }));

const glyphs = halfWideGlyphs(" 0123456789MarchJunewsoifdtly");
const AS_SET: LineScale = { size: 1, scaleX: 1 };
const DATE = "14 March";
const SPANS = [
  aSpan({ id: "first", text: `was ${DATE}`, room_pt: 50 }),
  aSpan({
    id: "similar",
    text: `${DATE} too`,
    font: "Named",
    fidelity: "substitute",
    substitute: "Liberation Serif",
    in_file: false,
  }),
  aSpan({ id: "field", text: `${DATE} filled`, form_field: true }),
  aSpan({ id: "redacted", text: `${DATE} secret`, page: 1 }),
  aSpan({ id: "other", text: "nothing to find", page: 1 }),
];
const DOC = aDoc({
  sentences: PSEUDO_SENTENCES,
  spans: SPANS,
  fonts: [aFont("Times-Roman", { glyphs }), aFont("Named", { glyphs })],
});

let editor: Editor;

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(renderStrips).mockReturnValue(new Promise<Render>(() => undefined));
  editor = createEditor(new File(["%PDF-"], "contract.pdf"), DOC, 2);
  change(editor, { kind: "add", edits: [aRedact("redacted")] });
  openFind(editor);
});

afterEach(() => {
  vi.useRealTimers();
});

function typeQueryAndWait(query: string) {
  typeQuery(editor, query);
  vi.advanceTimersByTime(FIND_DELAY_MS);
}

function typeReplacementAndWait(replacement: string) {
  typeReplacement(editor, replacement);
  vi.advanceTimersByTime(FIND_DELAY_MS);
}

const found = () => [...editor.store.get().find.matches].map(([page, spans]) => [page, [...spans.keys()]]);

function chipWarningOf(spanId: string, text: string): string | null {
  edit(editor, spanId, null);
  const state = editor.store.get();
  const verdict = troublesIn(state, text).verdict ?? state.layout.spans.get(spanId);
  if (verdict === undefined) throw new Error(`no span ${spanId}`);
  return shortWarningOf(verdict);
}

function updatesOf(run: () => void): EditorState[] {
  const heard: EditorState[] = [];
  const stop = editor.store.subscribe(() => heard.push(editor.store.get()));
  run();
  stop();
  return heard;
}

describe("find", () => {
  test("finds once typing stops, in every span that reads it but a form field's or a redaction's", () => {
    typeQuery(editor, DATE);
    expect(editor.store.get().find.query).toBe(DATE);
    expect(found()).toEqual([]);

    vi.advanceTimersByTime(FIND_DELAY_MS);
    expect(found()).toEqual([[0, ["first", "similar"]]]);
    expect(editor.store.get().announcement.text).toBe("2 PLACES, 1 OF THEM WILL LOOK DIFFERENT");
  });

  test("counts a place as looking different for its font, and for the words it would read", () => {
    typeQueryAndWait(DATE);
    expect(findCount(editor.store.get())).toEqual({ places: 2, mismatches: 1, leftAsTheyAre: 0, sameWords: 0 });

    typeReplacementAndWait("14 June");
    expect(findCount(editor.store.get())).toEqual({ places: 2, mismatches: 1, leftAsTheyAre: 0, sameWords: 0 });
    typeReplacementAndWait("14 Juné");
    expect(findCount(editor.store.get())).toEqual({ places: 2, mismatches: 2, leftAsTheyAre: 0, sameWords: 0 });
    typeReplacementAndWait("14 June and the whole of the year that follows it");
    expect(findCount(editor.store.get())).toEqual({ places: 2, mismatches: 2, leftAsTheyAre: 0, sameWords: 0 });
  });

  test("counts the span being typed in by the words typed, as Change all changes them", () => {
    edit(editor, "first", null);
    const typed = `was ${DATE} and the whole of the year that follows it`;
    typeInto(editor, typed);
    typeQueryAndWait(DATE);
    typeReplacementAndWait("14 June");
    expect(findCount(editor.store.get())).toEqual({ places: 2, mismatches: 2, leftAsTheyAre: 0, sameWords: 0 });
    changeAll(editor);
    expect(editor.store.get().reading.spans.get("first")?.text).toBe(typed.replace(DATE, "14 June"));
  });

  test("counts a place by the verdict its change would get, as the chip says it of that edit", () => {
    const lacking = aSpan({
      id: "total",
      text: "Total 14 €",
      fidelity: "substitute",
      substitute: "Liberation Serif Regular",
    });
    const font = aFont("Times-Roman", {
      substitute: "Liberation Serif Regular",
      glyphs: halfWideGlyphs("Total 0123456789"),
    });
    editor = createEditor(new File(["%PDF-"], "invoice.pdf"), aDoc({ spans: [lacking], fonts: [font] }), 2);
    openFind(editor);
    typeQueryAndWait("14 €");
    expect(findCount(editor.store.get())).toEqual({ places: 1, mismatches: 1, leftAsTheyAre: 0, sameWords: 0 });

    typeReplacementAndWait("2");
    expect(findCount(editor.store.get())).toEqual({ places: 1, mismatches: 0, leftAsTheyAre: 0, sameWords: 0 });
    changeAll(editor);
    expect(editor.store.get().reading.spans.get("total")?.text).toBe("Total 2");
    expect(chipWarningOf("total", "Total 2")).toBeNull();
    expect(chipWarningOf("total", "Total 14 €")).toBe("a similar font");
  });

  test("says the count in the server's words, in the form each count takes", () => {
    const sentence = (places: number, mismatches: number, leftAsTheyAre = 0) =>
      countSentence({ places, mismatches, leftAsTheyAre, sameWords: 0 }, PSEUDO_SENTENCES);
    expect(sentence(0, 0)).toBe("NOTHING MATCHES");
    expect(sentence(1, 0)).toBe("1 PLACE WILL LOOK IDENTICAL");
    expect(sentence(14, 3)).toBe("14 PLACES, 3 OF THEM WILL LOOK DIFFERENT");
    expect(sentence(2, 2)).toBe("2 PLACES WILL LOOK DIFFERENT");
    expect(sentence(2, 0, 2)).toBe("2 PLACES CAN'T BE LEFT EMPTY");
    expect(sentence(14, 0, 2)).toBe("14 PLACES, 2 OF THEM CAN'T BE LEFT EMPTY");
    expect(sentence(14, 3, 2)).toBe("14 PLACES, 3 OF THEM WILL LOOK DIFFERENT / 2 OF THEM CAN'T BE LEFT EMPTY");
  });

  test("keeps apart the part of the count that warns, for --warn, and nothing else", () => {
    const shown = (places: number, mismatches: number) =>
      countShown({ places, mismatches, leftAsTheyAre: 0, sameWords: 0 }, PSEUDO_SENTENCES);
    expect(shown(14, 3)).toEqual({ plain: "14 PLACES, ", warned: "3 OF THEM WILL LOOK DIFFERENT" });
    expect(shown(2, 2)).toEqual({ plain: "", warned: "2 PLACES WILL LOOK DIFFERENT" });
    expect(shown(1, 0)).toEqual({ plain: "1 PLACE WILL LOOK IDENTICAL", warned: "" });
  });

  test("Change all while typing keeps the words, as their own step, found as typed, all in one update", () => {
    edit(editor, "other", null);
    typeInto(editor, `${DATE} now`);
    typeQuery(editor, DATE);
    typeReplacement(editor, "14 June");
    const [changed, ...more] = updatesOf(() => changeAll(editor));
    expect(more).toEqual([]);
    expect(changed?.draft).toBeNull();
    expect(changed?.reading.spans.get("other")?.text).toBe("14 June now");
    expect(changed?.find.changed).toBe(3);

    undo(editor);
    expect(editor.store.get().reading.spans.get("other")?.text).toBe(`${DATE} now`);
  });

  test("from a Change all until words are typed in the bar, its fields' undo and redo are the document's", () => {
    const afterChangeAll = () => editor.store.get().find.afterChangeAll;
    typeQueryAndWait(DATE);
    typeReplacementAndWait("14 June");
    expect(afterChangeAll()).toBe(false);
    changeAll(editor);
    undo(editor);
    expect(afterChangeAll()).toBe(true);

    typeReplacement(editor, "15 June");
    expect(afterChangeAll()).toBe(false);
    changeAll(editor);
    typeQuery(editor, "14");
    expect(afterChangeAll()).toBe(false);
  });

  test("Change all pressed again while the bar still says what it changed changes nothing more", () => {
    typeQueryAndWait(DATE);
    typeReplacementAndWait(`${DATE} or so`);
    changeAll(editor);
    changeAll(editor);
    expect(editor.store.get().reading.spans.get("first")?.text).toBe(`was ${DATE} or so`);
    expect(editor.store.get().find.changed).toBe(2);

    undo(editor);
    expect(editor.store.get().reading.spans.get("first")).toBeUndefined();
    changeAll(editor);
    expect(editor.store.get().reading.spans.get("first")?.text).toBe(`was ${DATE} or so`);
  });

  test("Change all leaves as it was a place it would leave empty, as typing does, and the count says so first", () => {
    const spans = [aSpan({ id: "date", text: DATE }), aSpan({ id: "first", text: `was ${DATE}` })];
    const doc = aDoc({ sentences: PSEUDO_SENTENCES, spans, fonts: DOC.fonts });
    editor = createEditor(new File(["%PDF-"], "contract.pdf"), doc, 2);
    openFind(editor);
    typeQueryAndWait(DATE);
    typeReplacementAndWait("  ");
    expect(countSentence(findCount(editor.store.get()), PSEUDO_SENTENCES)).toBe(
      "2 PLACES, 1 OF THEM CAN'T BE LEFT EMPTY",
    );
    changeAll(editor);
    const { reading, announcement } = editor.store.get();
    expect(reading.spans.get("date")).toBeUndefined();
    expect(reading.spans.get("first")?.text).toBe("was   ");
    expect(announcement.text).toBe("CHANGED 1 PLACE.");
    expect(found()).toEqual([[0, ["date"]]]);
  });

  test("a place that reads the new words already isn't changed, nor counted as one that will look different", () => {
    typeQueryAndWait(DATE);
    typeReplacementAndWait(DATE);
    expect(findCount(editor.store.get())).toEqual({ places: 2, mismatches: 0, leftAsTheyAre: 0, sameWords: 2 });
    const before = editor.store.get().history;
    changeAll(editor);
    expect(editor.store.get().history).toBe(before);
    expect(editor.store.get().find.changed).toBeNull();
  });

  test("Change all says how many places it changed, leaving out those that read the new words already", () => {
    const spans = [aSpan({ id: "upper", text: DATE }), aSpan({ id: "lower", text: DATE.toLowerCase() })];
    const fonts = [aFont("Times-Roman", { glyphs: halfWideGlyphs(`${DATE}m`) })];
    editor = createEditor(new File(["%PDF-"], "contract.pdf"), aDoc({ sentences: PSEUDO_SENTENCES, spans, fonts }), 2);
    openFind(editor);
    typeQueryAndWait(DATE);
    typeReplacementAndWait(DATE);
    expect(findCount(editor.store.get())).toEqual({ places: 2, mismatches: 0, leftAsTheyAre: 0, sameWords: 1 });
    changeAll(editor);
    const { reading, announcement, find } = editor.store.get();
    expect(reading.edits).toEqual([aReplace("lower", DATE)]);
    expect(announcement.text).toBe("CHANGED 1 PLACE.");
    expect(find.changed).toBe(1);
  });

  test("an edit elsewhere keeps a page's marks the same object, so that page doesn't redraw", () => {
    typeQueryAndWait(DATE);
    const marks = editor.store.get().find.matches.get(0);
    change(editor, { kind: "add", edits: [aReplace("other", "still nothing")] });
    expect(editor.store.get().find.matches.get(0)).toBe(marks);
  });

  describe("in an edited span, a match sits where the edit draws its words, not where the original's were", () => {
    const line = aSpan({ id: "line", text: "abcdefghij", size: 10, bbox: { x0: 100, y0: 0, x1: 150, y1: 12 } });
    const glyphs = halfWideGlyphs("abcdefghijklmnopqrst");
    const longer = "abcdefghijklmnopqrst";

    test.each<[string, { scale?: LineScale; fit?: FitInfo }, { x0: number; x1: number }]>([
      ["a longer edit left long: past where the original ended", {}, { x0: 150, x1: 170 }],
      [
        "a longer edit narrowed to end where the original did: narrowed with it",
        { scale: { size: 1, scaleX: 0.5 } },
        { x0: 125, x1: 135 },
      ],
      [
        "once the server drew it, as long as its fit says",
        { fit: aFit({ strategy: "as-is", delta_pt: 70 }) },
        { x0: 160, x1: 184 },
      ],
    ])("%s", (_, { scale = AS_SET, fit }, at) => {
      const widePt = drawnWidthOf(line, { text: longer, glyphs, scale, fit });
      const matches = matchesIn(longer, "klmn", { matchCase: false, wholeWords: false });
      expect(matchesAcross(line, { text: longer, matches, glyphs, widePt })).toEqual([at]);
    });

    test("a page takes the server's fit only while its strips show these words: the browser's preview, until then", () => {
      const reading = {
        span: line,
        text: "abcdefghijklmnopqrst",
        replaced: true,
        strategy: undefined,
        redacted: null,
      };
      const edits = { spans: [reading], newTexts: [] };
      const page = {
        spans: [line],
        edits,
        fits: { [line.id]: aFit({ delta_pt: 70 }) },
        fonts: new Map([[line.font, aFont(line.font, { glyphs })]]),
        rules: aDoc().fit,
        layout: layoutOf(aDoc({ spans: [line] })),
        typingIn: null,
      };
      const matches = new Map([[line.id, matchesIn(reading.text, "klmn", { matchCase: false, wholeWords: false })]]);
      const tints = (drawnFrom: typeof edits | undefined) =>
        tintsOn({ ...page, drawnFrom }, matches).map(({ x0, x1 }) => ({ x0, x1 }));
      expect(tints(edits)).toEqual([{ x0: 160, x1: 184 }]);
      expect(tints(undefined)).toEqual([{ x0: 150, x1: 170 }]);
    });
  });
});

describe("stepping through the places found", () => {
  const current = () => editor.store.get().find.current;

  test("a step before typing has stopped finds first, and a new search starts from the top again", () => {
    typeQuery(editor, DATE);
    stepFind(editor, -1);
    expect(current()).toBe("similar");
    vi.advanceTimersByTime(FIND_DELAY_MS);
    expect(current()).toBe("similar");
    typeQueryAndWait("14 M");
    expect(current()).toBeNull();
    expect(placeAt(editor.store.get())).toBeNull();
  });
});

describe("a line of several runs", () => {
  const RUNS = [
    aSpan({ id: "before", text: "Please read " }),
    aSpan({ id: "bold", text: "the", font: "Times-Bold", bbox: { x0: 130, y0: 100, x1: 145, y1: 112 } }),
    aSpan({ id: "after", text: " terms today.", bbox: { x0: 145, y0: 100, x1: 200, y1: 112 } }),
  ];
  const ON_A_LINE = aDoc({
    sentences: PSEUDO_SENTENCES,
    spans: RUNS,
    lines: [{ span_ids: RUNS.map(({ id }) => id), room_pt: 100 }],
    fonts: [aFont("Times-Roman", { glyphs }), aFont("Times-Bold", { glyphs })],
  });

  beforeEach(() => {
    editor = createEditor(new File(["%PDF-"], "terms.pdf"), ON_A_LINE, 1);
    openFind(editor);
  });

  test("finds words that run into bold as one place, and Change all puts the new words in the run where it starts", () => {
    typeQueryAndWait("read the terms");
    const onPage = editor.store.get().find.matches.get(0);
    expect(findCount(editor.store.get()).places).toBe(1);
    expect(onPage?.get("before")).toEqual([{ start: 7, end: 12 }]);
    expect(onPage?.get("bold")).toEqual([{ start: 0, end: 3 }]);
    expect(onPage?.get("after")).toEqual([{ start: 0, end: 6 }]);

    typeReplacement(editor, "see our rules");
    changeAll(editor);
    expect(editor.store.get().reading.edits).toEqual([
      {
        kind: "replace_runs",
        runs: [
          { span_id: "before", text: "Please see our rules" },
          { span_id: "bold", text: "" },
          { span_id: "after", text: " today." },
        ],
      },
    ]);
  });

  describe("words in one run of a line", () => {
    const LONGER = ["Please read ", "these", " terms today."];
    const changedByHand = (doc: typeof ON_A_LINE) => {
      const byHand = createEditor(new File(["%PDF-"], "terms.pdf"), doc, 1);
      edit(byHand, "bold", null);
      typeIntoRuns(byHand, LONGER);
      const { sentences, verdict } = troublesIn(byHand.store.get(), LONGER);
      finish(byHand, true);
      return { edits: byHand.store.get().reading.edits, sentences, warning: verdict && shortWarningOf(verdict) };
    };

    test("Change all moves the rest of the line along, as the same words typed by hand do, and counts it so first", () => {
      typeQueryAndWait("the");
      typeReplacementAndWait("these");
      expect(changedByHand(ON_A_LINE)).toMatchObject({ sentences: [], warning: null });
      expect(findCount(editor.store.get())).toEqual({ places: 1, mismatches: 0, leftAsTheyAre: 0, sameWords: 0 });

      changeAll(editor);
      expect(editor.store.get().reading.edits).toEqual(changedByHand(ON_A_LINE).edits);
      expect(editor.store.get().reading.edits).toEqual([
        { kind: "replace_runs", runs: RUNS.map(({ id }, index) => ({ span_id: id, text: LONGER[index] })) },
      ]);
    });

    test("counts the place as looking different where the words it moves along are in a similar font", () => {
      const similar = {
        font: "Named",
        fidelity: "substitute",
        substitute: "Liberation Serif",
        in_file: false,
      } as const;
      const roomy = (run: SpanInfo) => (run.id === "bold" ? { ...run, room_pt: 50 } : run);
      const spans = RUNS.map((run) => (run.id === "after" ? { ...run, ...similar } : roomy(run)));
      const doc = { ...ON_A_LINE, spans, fonts: [...ON_A_LINE.fonts, aFont("Named", { glyphs })] };
      editor = createEditor(new File(["%PDF-"], "terms.pdf"), doc, 1);
      openFind(editor);
      typeQueryAndWait("the");
      expect(findCount(editor.store.get()).mismatches).toBe(0);

      typeReplacementAndWait("these");
      expect(changedByHand(doc).warning).toBe("a similar font");
      expect(findCount(editor.store.get()).mismatches).toBe(1);
    });

    test("on a line with a redaction they change alone, in their own room: a line's edit can't hold redacted words", () => {
      change(editor, { kind: "add", edits: [aRedact("before")] });
      typeQueryAndWait("the");
      typeReplacementAndWait("these");
      expect(findCount(editor.store.get())).toEqual({ places: 1, mismatches: 1, leftAsTheyAre: 0, sameWords: 0 });
      changeAll(editor);
      expect(editor.store.get().reading.edits).toEqual([aRedact("before"), aReplace("bold", "these")]);
    });
  });
});
