import { beforeEach, describe, expect, test, vi } from "vitest";
import { ProblemError, renderStrips } from "../api/client";
import type { Render } from "../api/types";
import {
  A4,
  aBoldSentence,
  aDeletePage,
  aDoc,
  aDocumentNotice,
  aFit,
  aFont,
  aProblem,
  aRedact,
  aReplace,
  aReply,
  aSpan,
  halfWideGlyphs,
  PSEUDO_SENTENCES,
} from "../fixtures";
import { typeAndKeep } from "../testing";
import {
  changedCount,
  changesShown,
  createEditor,
  type Editor,
  putBack,
  redo,
  runLongSentence,
  undo,
  warnedCount,
} from "./editor";
import { chooseFont } from "./fontChoices";
import { keptNewTexts, moveNewText, openNewTextAgain, openNewTextAt, takeOutNewText } from "./newText";
import { plain, warn } from "./notices";
import { deletePage, putPageBack } from "./pageDeletion";
import { redact } from "./redaction";
import { edit, finish, typeInto, typeIntoRuns } from "./typing";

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
  fonts: [
    aFont("Kept", { glyphs: halfWideGlyphs("abcdefghijklmnopqrstuvwxyz ") }),
    aFont("Named", { substitute: "Liberation Serif Regular" }),
  ],
});
const FILE = new File(["%PDF-"], "contract.pdf");

let editor: Editor;

beforeEach(() => {
  vi.mocked(renderStrips)
    .mockReset()
    .mockReturnValue(new Promise<Render>(() => undefined));
  editor = createEditor(FILE, DOC, 2);
});

describe("a change to the history", () => {
  test("a change goes to the server to draw; what export, reopening and a drop said goes, the document's stays", () => {
    const found = aDocumentNotice("This file is signed.", "signed");
    editor = createEditor(FILE, { ...DOC, notices: [found] }, 2);
    const { notices } = editor.store.get();
    const drop = warn("Only a PDF can be dropped here.");
    editor.store.set({
      notices: { ...notices, export: [plain("Downloaded contract.pdf.")], reopen: plain("Opened."), drop },
    });
    typeAndKeep(editor, "own", "now");
    expect(editor.store.get().notices).toEqual({
      document: [{ ...warn(found.detail), type: "signed" }],
      export: [],
      reopen: null,
      font: null,
      drop: null,
    });
    expect(renderStrips).toHaveBeenCalledTimes(1);
  });

  test("a render that fails is heard as well as shown, and the same failure again isn't announced twice", async () => {
    const down = "We can't work on files right now. Try again in a few minutes.";
    vi.mocked(renderStrips).mockRejectedValue(new ProblemError(aProblem(503, down)));
    typeAndKeep(editor, "own", "now");
    await vi.waitFor(() => expect(editor.store.get().announcement.text).toBe(down));

    typeAndKeep(editor, "own", "then");
    const failedOnce = editor.store.get().drawn;
    await vi.waitFor(() => expect(editor.store.get().drawn).not.toBe(failedOnce));

    expect(editor.store.get().announcement.text).toBe("CHANGED TO “then”.");
  });

  test("the bar counts changes, and the ones that won't match: in a similar font, or once one won't, looking different", () => {
    typeAndKeep(editor, "own", "now");
    typeAndKeep(editor, "substituted", "now");
    expect(changedCount(editor.store.get())).toBe(2);
    expect(warnedCount(editor.store.get())).toEqual({ count: 1, different: false });
    const turned = aSpan({ id: "turned", fidelity: "approximate", why: { code: "turned_text", params: {} } });
    const elsewhere = aSpan({
      id: "elsewhere",
      font: "Kept",
      fidelity: "substitute",
      substitute: "Liberation Serif Regular",
      in_file: false,
    });
    editor = createEditor(FILE, aDoc({ spans: [...DOC.spans, turned, elsewhere], fonts: DOC.fonts }), 2);
    typeAndKeep(editor, "substituted", "now");
    typeAndKeep(editor, "turned", "now");
    typeAndKeep(editor, "elsewhere", "now");
    expect(warnedCount(editor.store.get())).toEqual({ count: 3, different: true });
  });

  test("a line's edit is one change, warned once, however many of its runs it draws again", async () => {
    const similar = aFit({ fidelity: "substitute", substitute: "Liberation Serif Regular" });
    const fits = { before: similar, bold: similar, after: similar };
    vi.mocked(renderStrips).mockResolvedValue(aReply({ fits }));
    const sentence = aBoldSentence();
    const spans = sentence.spans.map((span) => ({ ...span, fidelity: "substitute" as const, in_file: false }));
    editor = createEditor(FILE, aDoc({ ...sentence, spans }), 2);
    edit(editor, "before", null);
    typeIntoRuns(editor, ["Text is now grouped into ", "spans", " (one style)"], { caret: null });
    finish(editor, true);
    await vi.waitFor(() => expect(editor.store.get().drawn.fits.get(0)?.after).toBeDefined());
    expect(changedCount(editor.store.get())).toBe(1);
    expect(warnedCount(editor.store.get())).toEqual({ count: 1, different: false });
    expect(changesShown({ changed: 1, ...warnedCount(editor.store.get()) }, PSEUDO_SENTENCES).plain).toBe("");
  });
});

describe("the bar's count", () => {
  test("says the server's sentences, whole, the part that warns kept apart as Find's is", () => {
    const shown = (changed: number, count: number, different: boolean) =>
      changesShown({ changed, count, different }, PSEUDO_SENTENCES);
    expect(shown(3, 0, false)).toEqual({ plain: "3 CHANGES", warned: "" });
    expect(shown(1, 1, false)).toEqual({ plain: "", warned: "1 CHANGE IN A SIMILAR FONT" });
    expect(shown(2, 2, true)).toEqual({ plain: "", warned: "2 CHANGES WILL LOOK DIFFERENT" });
    expect(shown(3, 1, false)).toEqual({ plain: "3 CHANGES, ", warned: "1 OF THEM IN A SIMILAR FONT" });
    expect(shown(1234, 2, true)).toEqual({ plain: "1,234 CHANGES, ", warned: "2 OF THEM WILL LOOK DIFFERENT" });
  });

  test("counts the changes left long past their room in the server's sentence", async () => {
    const tooLong = aFit({
      message: "about 12% too long",
      message_parts: [{ code: "too_long", params: { percent: 12 } }],
    });
    vi.mocked(renderStrips).mockResolvedValue(aReply({ fits: { own: tooLong } }));
    const before = editor.store.get().drawn;
    typeAndKeep(editor, "own", "now and then");
    await vi.waitFor(() => expect(editor.store.get().drawn).not.toBe(before));
    expect(runLongSentence(editor.store.get())).toBe("1 TOO LONG FOR ITS PLACE");
  });
});

describe("new text", () => {
  const heard = () => editor.store.get().announcement.text;
  const onlyText = () => {
    const [text] = keptNewTexts(editor.store.get().reading);
    if (text === undefined) throw new Error("new text is on the page");
    return text;
  };

  test("put on a page, set in a face, moved, typed into again, undone and taken out, it says the server's sentences", () => {
    openNewTextAt(editor, 0, [100, 300]);
    chooseFont(editor, "page:Named", { widthOf: () => 50 });
    expect(heard()).toBe("SET IN Named.");
    typeInto(editor, "Signed");
    finish(editor, true);
    expect(heard()).toBe("ADDED “Signed”.");
    moveNewText(editor, onlyText().newTextId, { by: [10, 0], nudge: false, widthPt: 50 });
    expect(heard()).toBe("MOVED “Signed”.");
    openNewTextAgain(editor, onlyText().newTextId);
    typeInto(editor, "Signed again");
    finish(editor, true);
    expect(heard()).toBe("CHANGED TO “Signed again”.");
    undo(editor);
    expect(heard()).toBe("BACK TO “Signed”.");
    openNewTextAgain(editor, onlyText().newTextId);
    typeInto(editor, "");
    finish(editor, true);
    expect(heard()).toBe("TOOK OUT “Signed”.");
    undo(editor);
    redo(editor);
    expect(heard()).toBe("TOOK OUT “Signed”.");
  });
});

describe("a change put back from its own note", () => {
  const heard = () => editor.store.get().announcement.text;
  const sent = () => editor.store.get().reading.edits;
  const earlier = aReplace("own", "now");

  beforeEach(() => {
    editor = createEditor(FILE, { ...DOC, pages: [A4, A4] }, 2);
    typeAndKeep(editor, "own", "now");
  });

  test("a redaction comes back with undo, before any earlier change goes, and redo puts its words back again", () => {
    redact(editor, "substituted");
    putBack(editor, "substituted");
    expect(sent()).toEqual([earlier]);
    undo(editor);
    expect(sent()).toEqual([earlier, aRedact("substituted")]);
    expect(heard()).toBe("REDACTED “was substituted”.");
    redo(editor);
    expect(sent()).toEqual([earlier]);
    expect(heard()).toBe("PUT BACK “was substituted”.");
  });

  test("new text taken out comes back with undo, every version of it, and redo takes it out again", () => {
    openNewTextAt(editor, 0, [100, 300]);
    typeInto(editor, "Signed");
    finish(editor, true);
    const [added] = keptNewTexts(editor.store.get().reading);
    moveNewText(editor, added?.newTextId ?? 0, { by: [10, 0], nudge: false, widthPt: 50 });
    const moved = sent();
    takeOutNewText(editor, added?.newTextId ?? 0);
    expect(sent()).toEqual([earlier]);
    undo(editor);
    expect(sent()).toEqual(moved);
    expect(heard()).toBe("CHANGED TO “Signed”.");
    redo(editor);
    expect(sent()).toEqual([earlier]);
    expect(heard()).toBe("TOOK OUT “Signed”.");
  });

  test("a page put back from its slip is left out again by undo, and redo puts it back", () => {
    deletePage(editor, 1);
    putPageBack(editor, 1);
    expect(sent()).toEqual([earlier]);
    undo(editor);
    expect(sent()).toEqual([earlier, aDeletePage(1)]);
    expect(heard()).toBe("Page 2 is left out of the download");
    redo(editor);
    expect(sent()).toEqual([earlier]);
    expect(heard()).toBe("Page 2 is back in the download");
  });

  test("a redo waiting goes as it's put back, as it does for any change", () => {
    undo(editor);
    redact(editor, "substituted");
    undo(editor);
    typeAndKeep(editor, "own", "now");
    putBack(editor, "own");
    redo(editor);
    expect(sent()).toEqual([]);
  });
});
