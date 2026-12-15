import { beforeEach, describe, expect, test, vi } from "vitest";
import { renderStrips } from "../api/client";
import type { Render } from "../api/types";
import { aBoldSentence, aDoc, aFont, aRedact, aSpan, halfWideGlyphs, PSEUDO_SENTENCES, SENTENCES } from "../fixtures";
import { typeAndKeep } from "../testing";
import { change, createEditor, type Editor, undo } from "./editor";
import { changeAll, openFind, typeQuery, typeReplacement } from "./find";
import { lineValueIn } from "./formattedValues";
import { setWarningMuted } from "./mutedWarnings";
import { deletePage } from "./pageDeletion";
import { edit, fieldFocused, finish, stepWayOut, troublesIn, typeInto, typeIntoRuns } from "./typing";
import { fill } from "./words";

vi.mock(import("../api/client"), async (original) => ({ ...(await original()), renderStrips: vi.fn() }));

const DOC = aDoc({
  sentences: PSEUDO_SENTENCES,
  spans: [
    aSpan({ id: "own", font: "Kept" }),
    aSpan({
      id: "substituted",
      font: "Named",
      fidelity: "substitute",
      substitute: "Liberation Serif Regular",
      in_file: false,
    }),
  ],
  fonts: [aFont("Kept"), aFont("Named", { substitute: "Liberation Serif Regular" })],
});
const FILE = new File(["%PDF-"], "contract.pdf");

let editor: Editor;

beforeEach(() => {
  vi.mocked(renderStrips)
    .mockReset()
    .mockReturnValue(new Promise<Render>(() => undefined));
  editor = createEditor(FILE, DOC, 2);
});

describe("an edit", () => {
  test("with its font's warning muted, what the words typed come to is heard in the server's sentence, whole", () => {
    const own = aSpan({ id: "own", text: "abc", font: "Kept" });
    const fonts = [aFont("Kept", { glyphs: halfWideGlyphs("abc") })];
    editor = createEditor(FILE, aDoc({ sentences: PSEUDO_SENTENCES, spans: [own], fonts }), 2);
    setWarningMuted(editor, "Kept", { muted: true });
    edit(editor, "own", null);
    typeInto(editor, "abc\u2713");
    expect(editor.store.get().announcement.text).toMatch(/ \/ THIS EDIT WILL LOOK DIFFERENT\.$/);
    typeInto(editor, "abcz");
    expect(editor.store.get().announcement.text).toMatch(/ \/ THIS EDIT WILL USE A SIMILAR FONT\.$/);
    typeInto(editor, "abc");
    expect(editor.store.get().announcement.text).toBe("THIS EDIT WILL LOOK IDENTICAL.");
  });

  test("the similar-font warning is heard when it first shows, not for each letter after, and again once it has gone and come back", () => {
    const own = aSpan({ id: "own", text: "abc", font: "Kept" });
    const fonts = [aFont("Kept", { glyphs: halfWideGlyphs("abc") })];
    editor = createEditor(FILE, aDoc({ sentences: PSEUDO_SENTENCES, spans: [own], fonts }), 2);
    edit(editor, "own", null);
    const heard = () => editor.store.get().announcement;
    typeInto(editor, "abcx");
    const first = heard();
    expect(first.text).toContain("x");
    typeInto(editor, "abcxy");
    expect(heard()).toBe(first);
    typeInto(editor, "abc");
    typeInto(editor, "abcy");
    expect(heard()).not.toBe(first);
    expect(heard().text).toContain("y");
  });

  test.each([
    {
      what: "a letter no font we ship draws is said to be left out before Enter, as the render will say it after",
      span: aSpan({ id: "edited", text: "abc", substitute: "Liberation Serif Bold", room_pt: 50 }),
      font: aFont("Times-Roman", { look_alike: "Liberation Serif Bold", glyphs: halfWideGlyphs("abc ") }),
      typed: "abc ✓",
      said: ["“✓” can't be drawn in any font we have, and will be left out"],
    },
    {
      what: "an email address typed so it no longer reads as one address is a trouble",
      span: aSpan({ id: "edited", text: "Write to anna@halde.de", room_pt: 100 }),
      font: aFont("Times-Roman", { glyphs: halfWideGlyphs("Write to anna@halde.de, bob") }),
      typed: "Write to anna@halde.de, bob@halde.de",
      said: [SENTENCES.email_broken],
    },
  ])("$what", ({ span, font, typed, said }) => {
    editor = createEditor(FILE, aDoc({ spans: [span], fonts: [font] }), 2);
    edit(editor, "edited", null);
    expect(troublesIn(editor.store.get(), span.text).sentences).toEqual([]);
    expect(troublesIn(editor.store.get(), typed).sentences).toEqual(said);
  });

  test("Up or Down chooses how a long line fits, and the edit takes it while it's offered", () => {
    const glyphs = halfWideGlyphs("abcdefghijklmnopqrstuvwxyz");
    const long = aSpan({ id: "long", text: "abcdefghijklmnopqrst" });
    const doc = aDoc({ sentences: PSEUDO_SENTENCES, spans: [long], fonts: [aFont("Times-Roman", { glyphs })] });
    editor = createEditor(FILE, doc, 2);
    edit(editor, "long", null);
    typeInto(editor, `${long.text}u`);
    expect(editor.store.get().announcement.text).toBe(
      "about 5% too long for its place: shorten it, or it runs into what's beside it / Up or Down chooses how it fits",
    );

    expect(stepWayOut(editor, 1)).toBe(true);
    expect(editor.store.get().announcement.text).toBe(SENTENCES.options.shrink?.label);
    expect(troublesIn(editor.store.get(), `${long.text}u`).sentences).toEqual([]);
    finish(editor, true);
    expect(editor.store.get().reading.edits).toEqual([
      { kind: "replace", span_id: "long", text: `${long.text}u`, strategy: "shrink" },
    ]);

    edit(editor, "long", null);
    typeInto(editor, `${long.text}uvwxyz`);
    expect(stepWayOut(editor, 1)).toBe(false);
    finish(editor, true);
    expect(editor.store.get().reading.edits.at(-1)).toEqual({
      kind: "replace",
      span_id: "long",
      text: `${long.text}uvwxyz`,
    });
  });

  test("a pasted tab or line separator becomes a space, and a bidi control is dropped, since the server refuses new text with one", () => {
    typeAndKeep(editor, "own", "\u202A+1 555\t0100\u202C Invoices are\u2028due\u2029by\u0085May");
    expect(editor.store.get().reading.spans.get("own")?.text).toBe("+1 555 0100 Invoices are due by May");
  });
});

describe("a signed document", () => {
  const glyphs = halfWideGlyphs("was signed is");
  const SIGNED = aDoc({
    spans: [aSpan({ id: "signed", font: "Kept" }), aSpan({ id: "later", page: 1, font: "Kept" })],
    fonts: [aFont("Kept", { glyphs })],
    signed: true,
  });

  const heardOnFocus = () => {
    edit(editor, "signed", null);
    fieldFocused(editor);
    const heard = editor.store.get().announcement.text;
    finish(editor, false);
    return heard;
  };

  test("the first edit's field hears that a change breaks the signature; once an edit or a page left out is in, no more, until it's undone", () => {
    editor = createEditor(FILE, SIGNED, 2);
    expect(heardOnFocus()).toBe(SENTENCES.edit_breaks_signature);
    typeAndKeep(editor, "signed", "is signed");
    expect(heardOnFocus()).not.toContain(SENTENCES.edit_breaks_signature);
    undo(editor);
    expect(heardOnFocus()).toBe(SENTENCES.edit_breaks_signature);
    deletePage(editor, 1);
    expect(heardOnFocus()).not.toContain(SENTENCES.edit_breaks_signature);
  });
});

describe("a line of several runs", () => {
  const line = aBoldSentence();
  const words = ["Text is grouped into ", "spans", " (one style)"];

  beforeEach(() => {
    editor = createEditor(FILE, aDoc({ ...line, sentences: PSEUDO_SENTENCES }), 2);
  });

  test("too long against the whole line's room, not the run's: what follows the run moves along", () => {
    edit(editor, "before", null);
    const fits = troublesIn(editor.store.get(), ["Text is grouped into ", "spansxxxx", " (one style)"]);
    expect(fits.sentences).toEqual([]);
    const past = troublesIn(editor.store.get(), ["Text is grouped into ", "spansxxxxx", " (one style)"]);
    expect(past.sentences).toEqual([fill(PSEUDO_SENTENCES.too_long, { percent: "20" })]);
  });

  test("before any change it says what any of its runs would come to: the worst of them", () => {
    const similar = { fidelity: "substitute" as const, substitute: "Liberation Serif Regular", in_file: false };
    const [before, bold, after] = line.spans;
    if (before === undefined || bold === undefined || after === undefined) throw new Error("three runs");
    editor = createEditor(FILE, aDoc({ ...line, spans: [before, { ...bold, ...similar }, after] }), 2);
    edit(editor, "before", null);
    expect(troublesIn(editor.store.get(), words).verdict).toMatchObject(similar);
  });

  test("a span of it redacted whole asks first, for the whole line", () => {
    change(editor, { kind: "add", edits: [aRedact("bold")] });
    edit(editor, "after", null);
    expect(editor.store.get().draft).toBeNull();
    expect(editor.store.get().unredacting).toMatchObject({ spanId: "before" });
  });

  test("Change all over a line already edited keeps the rest of its edit", () => {
    edit(editor, "bold", null);
    typeIntoRuns(editor, ["Text is grouped into ", "SPANS", " (one style)"]);
    finish(editor, true);
    openFind(editor);
    typeQuery(editor, "style");
    typeReplacement(editor, "face");
    changeAll(editor);
    const texts = [...editor.store.get().reading.spans.values()].map(({ text }) => text);
    expect(texts).toEqual(["Text is grouped into ", "SPANS", " (one face)"]);
  });

  test("a value across two runs is offered no editor: writing it would give one run's words the other's style", () => {
    expect(lineValueIn(["Pay $1,", "200.00 now"], { dates: null, at: undefined, held: null })).toBeUndefined();
  });
});
