import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { type RenderResult, render } from "vitest-browser-react";
import "../../styles/tokens.css";
import "../../styles/base.css";
import { exportPdf, fontList, ProblemError, pageImage, putFont, renderStrips, stillThere } from "../../api/client";
import type { Document, Render } from "../../api/types";
import { animationsDone, colorOf, dropFontOn, emulateTouchScreen, middleOf, tapAt } from "../../browserTesting";
import { type PersistedWork, persistState } from "../../documents/localPersistence";
import {
  A4,
  aBoldSentence,
  aDoc,
  aDocumentNotice,
  aFont,
  aFontList,
  aLeftOutNotice,
  aProblem,
  aRedaction,
  aReplace,
  aReply,
  aSkipped,
  aSpan,
  aSpanNotice,
  halfWideGlyphs,
  SENTENCES,
} from "../../fixtures";
import { aPageImage } from "../../testing";
import { LINE_BELOW_EM, NOTE_CLOSE_DELAY_MS } from "../constants";
import { learnDateLanguages } from "../dateNames";
import { fill } from "../words";
import { EditorShell } from "./EditorShell";

vi.mock(import("../../documents/localPersistence"), async (original) => ({
  ...(await original()),
  persistFile: vi.fn(async () => undefined),
  persistState: vi.fn(async () => undefined),
}));

vi.mock(import("../../api/client"), async (original) => ({
  ...(await original()),
  renderStrips: vi.fn(),
  stillThere: vi.fn(async () => true),
  pageImage: vi.fn(async () => aPageImage()),
  putFont: vi.fn(),
  exportPdf: vi.fn(),
  upload: vi.fn(),
  documentOf: vi.fn(),
  fontList: vi.fn(),
}));

const span = aSpan({ id: "s1", text: "was here", size: 20, bbox: { x0: 72, y0: 100, x1: 152, y1: 124 } });
const DOC = aDoc({ spans: [span], fonts: [aFont("Times-Roman")] });

const LETTERS = halfWideGlyphs("abcdefghijklmnopqrstuvwxyz ");
const NAMED = aFont("Arial", { substitute: "Liberation Sans Regular", glyphs: LETTERS });
const ARIAL_SPAN = aSpan({
  ...span,
  font: "Arial",
  fidelity: "substitute",
  substitute: "Liberation Sans Regular",
  in_file: false,
});
const ARIAL_DOC = aDoc({ spans: [ARIAL_SPAN], fonts: [NAMED] });
const USERS_COPY = aDoc({
  spans: [{ ...ARIAL_SPAN, fidelity: "exact", substitute: null }],
  fonts: [aFont("Arial", { attached: true, glyphs: { ...LETTERS, Y: 667 } })],
});
const FONT_FILE = new File(["a font"], "arial.ttf", { type: "font/ttf" });
const MISMATCH = "This isn't the font the document uses. Its letters are a different width.";
const SIGNED = "This PDF is signed. Any change breaks the signature, and so does downloading it from here.";
const signedOf = (doc: Document) => ({ ...doc, signed: true, notices: [aDocumentNotice(SIGNED, "signed_file")] });
const UNREMOVED = aReply({
  redactions: { s1: aRedaction({ verified: false, message: "This text couldn't be removed." }) },
});

beforeEach(() => {
  vi.mocked(renderStrips)
    .mockReset()
    .mockReturnValue(new Promise<Render>(() => undefined));
  vi.mocked(putFont).mockReset();
  vi.mocked(fontList).mockReset().mockResolvedValue(aFontList());
});

function openEditor({
  doc = DOC,
  name = "contract.pdf",
  onOpen = vi.fn(),
  persisted,
}: {
  doc?: Document;
  name?: string;
  onOpen?: (file: File) => void;
  persisted?: PersistedWork<unknown>;
} = {}) {
  return render(
    <EditorShell opened={{ file: new File(["%PDF-"], name), doc }} onOpen={onOpen} persisted={persisted} />,
  );
}

async function inWindow(width: number, height: number, run: () => Promise<void>) {
  const [wide, tall] = [window.innerWidth, window.innerHeight];
  await page.viewport(width, height);
  try {
    await run();
  } finally {
    await page.viewport(wide, tall);
  }
}

async function drawnButton(screen: RenderResult, name = "was here", { exact }: { exact?: boolean } = {}) {
  const button = screen.getByRole("button", { name, exact });
  await expect.element(button).toBeInTheDocument();
  return button;
}

async function editMark(screen: RenderResult, name = "was here", { exact }: { exact?: boolean } = {}) {
  const mark = await drawnButton(screen, name, { exact });
  mark.element().focus();
  await userEvent.keyboard("{Enter}");
  return mark;
}

async function typeInSpan(screen: RenderResult, text: string) {
  await editMark(screen);
  await screen.getByRole("textbox").fill(text);
}

async function findWords(screen: RenderResult, words: string) {
  await userEvent.keyboard("{Control>}f{/Control}");
  await userEvent.keyboard(words);
  return screen.getByRole("search");
}

async function changeSpan(screen: RenderResult, text: string) {
  await typeInSpan(screen, text);
  await userEvent.keyboard("{Enter}");
}

describe("the editor", () => {
  test("what the server's render says it did other than asked is shown under the bar, and heard", async () => {
    const drewOtherwise = "This page wouldn't take Times, so the line is drawn in Liberation Serif.";
    const leftOut = "An edit points at text that isn't in this document, so it was left out.";
    vi.mocked(renderStrips).mockResolvedValue(
      aReply({ notices: [aSpanNotice(drewOtherwise, span.id)], skipped: [aSkipped(0, leftOut)] }),
    );
    const screen = await openEditor();
    await changeSpan(screen, "is here");
    await expect.element(screen.getByText(drewOtherwise, { exact: true }).first()).toBeVisible();
    await expect.element(screen.getByText(leftOut, { exact: true }).first()).toBeVisible();
    await expect.element(screen.getByRole("status")).toHaveTextContent(`${drewOtherwise} ${leftOut}`);
  });

  test("an edit the render left out of the page is no change: not counted, not read out, and its note says why", async () => {
    const sentence = "Text is grouped into spans (one style)";
    const why = "Part of this line couldn't be taken off the page, so the whole line is left as it was.";
    vi.mocked(renderStrips).mockResolvedValue(aReply({ notices: [aLeftOutNotice(why, "bold")] }));
    const screen = await openEditor({ doc: aDoc(aBoldSentence()) });
    await editMark(screen, sentence);
    await userEvent.keyboard("{ArrowRight}!{Enter}");
    await expect.element(screen.getByText(why, { exact: true }).first()).toBeVisible();

    const mark = screen.getByRole("button", { name: sentence, exact: true });
    await expect.element(mark).toHaveAttribute("data-warned");
    await expect.element(screen.getByRole("banner").getByText("1 change", { exact: false })).not.toBeInTheDocument();
    const typed = `${sentence}!`;
    const note = screen.getByRole("button", { name: `Undo: “${typed}” was left out, so the page stays “${sentence}”` });
    await expect.element(note).toBeVisible();
    await note.click();
    await expect.element(screen.getByRole("status")).toHaveTextContent(fill(SENTENCES.put_back, { text: sentence }));
    expect(mark.element()).not.toHaveAttribute("data-warned");
  });

  test("a signed document says so under the bar as it opens, heard once, and it stays there past the first edit", async () => {
    const signed = signedOf(aDoc({ spans: [span], fonts: [aFont("Times-Roman", { glyphs: LETTERS })] }));
    const screen = await openEditor({ doc: signed });
    const line = screen.getByText(SIGNED, { exact: true }).first();
    await expect.element(line).toBeVisible();
    const underTheBar = screen.getByRole("banner").element().compareDocumentPosition(line.element());
    expect(underTheBar & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(line.element().closest("main")).toBeNull();
    await expect.element(screen.getByRole("status")).toHaveTextContent(SIGNED);
    await editMark(screen);
    await expect.element(screen.getByRole("status")).toHaveTextContent(SENTENCES.edit_breaks_signature);
    await screen.getByRole("textbox").fill("is here");
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByRole("status")).toHaveTextContent(fill(SENTENCES.changed_to, { text: "is here" }));
    await expect.element(screen.getByRole("status")).not.toHaveTextContent(SIGNED);
    await expect.element(line).toBeVisible();
  });
});

describe("finding your way", () => {
  const twice = aDoc({
    spans: [span, aSpan({ id: "s2", text: "here too", bbox: { x0: 72, y0: 140, x1: 152, y1: 164 } })],
    fonts: [aFont("Times-Roman")],
  });

  test("in find, Enter goes to the next place found and Shift+Enter the one before, round, each announced", async () => {
    const screen = await openEditor({ doc: twice });
    const bar = await findWords(screen, "here");
    await expect.element(bar.getByText("2 places will look identical")).toBeVisible();
    await userEvent.keyboard("{Enter}");
    await expect.element(bar.getByText("1 of 2")).toBeVisible();
    await expect.element(screen.getByRole("status")).toHaveTextContent("1 of 2");
    await userEvent.keyboard("{Enter}");
    await expect.element(bar.getByText("2 of 2")).toBeVisible();
    await userEvent.keyboard("{Enter}");
    await expect.element(bar.getByText("1 of 2")).toBeVisible();
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    await expect.element(bar.getByText("2 of 2")).toBeVisible();
    await bar.getByRole("button", { name: "Previous place" }).click();
    await expect.element(bar.getByText("1 of 2")).toBeVisible();
    const ringed = [...document.querySelectorAll("[data-found]")].filter(
      (found) => getComputedStyle(found).outlineStyle === "solid",
    );
    expect(ringed).toHaveLength(1);
  });

  test("the page ticks stay clear of every page, a page wider than the first too", async () => {
    const landscape = { ...A4, width: A4.height, height: A4.width };
    await inWindow(1440, 900, async () => {
      const screen = await openEditor({ doc: { ...DOC, pages: [A4, landscape] } });
      const ticks = screen.getByRole("navigation", { name: "Pages" }).getByRole("link");
      await expect.element(ticks.first()).toBeVisible();
      const ticksEnd = Math.max(...ticks.elements().map((tick) => tick.getBoundingClientRect().right));
      for (const name of ["Page 1", "Page 2"]) {
        const region = screen.getByRole("region", { name, exact: true }).element();
        expect(ticksEnd).toBeLessThanOrEqual(region.getBoundingClientRect().left);
      }
    });
  });

  test.each([
    ["beside the pages", 1440, 900],
    ["in its row above them", 600, 800],
  ])(
    "a page list longer than its room, %s, keeps the tick of the page in view and the count in sight, and moves only as far as that takes",
    async (_, width, height) => {
      await inWindow(width, height, async () => {
        const screen = await openEditor({ doc: { ...DOC, pages: Array.from({ length: 60 }, () => A4) } });
        const list = screen.getByRole("navigation", { name: "Pages" });
        const tick = (shownNumber: number) => list.getByRole("link", { name: `Page ${shownNumber}`, exact: true });
        const scrollTo = async (shownNumber: number) => {
          screen
            .getByRole("region", { name: `Page ${shownNumber}`, exact: true })
            .element()
            .scrollIntoView();
          await expect.element(tick(shownNumber)).toHaveAttribute("aria-current", "page");
        };
        await expect.element(tick(1)).toBeInViewport();
        await userEvent.keyboard("{End}");
        await expect.element(tick(60)).toHaveAttribute("aria-current", "page");
        await expect.element(tick(60)).toBeInViewport();
        await expect.element(list.getByText("60/60")).toBeInViewport();

        const ticks = list.getByRole("list").element();
        ticks.scrollBy(-60, -60);
        const whereTheReaderLeftIt = [ticks.scrollLeft, ticks.scrollTop];
        expect(Math.max(...whereTheReaderLeftIt)).toBeGreaterThan(0);
        await scrollTo(50);
        await expect.element(tick(50)).toBeInViewport();
        expect([ticks.scrollLeft, ticks.scrollTop]).toEqual(whereTheReaderLeftIt);

        await scrollTo(1);
        await expect.element(tick(1)).toBeInViewport();
        await expect.element(list.getByText("1/60")).toBeInViewport();
      });
    },
  );

  test("? lists every key the editor answers to, and Escape shuts the list", async () => {
    const screen = await openEditor();
    await drawnButton(screen);
    await userEvent.keyboard("?");
    const list = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    await expect.element(list).toBeVisible();
    await expect.element(list.getByText("The next place found, or the one before")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(list).not.toBeInTheDocument();
  });

  test("the shortcut list, taller than a short window, scrolls to its last row by the wheel and by the keys", async () => {
    await inWindow(720, 360, async () => {
      const screen = await openEditor();
      await drawnButton(screen);
      await userEvent.keyboard("?");
      const list = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
      const lastRow = list.getByText("This list");
      await expect.element(lastRow).not.toBeInViewport();
      await userEvent.wheel(list, { delta: { y: window.innerHeight } });
      await expect.element(lastRow).toBeInViewport({ ratio: 1 });
      await userEvent.keyboard("{Home}");
      await expect.element(lastRow).not.toBeInViewport();
      await userEvent.keyboard("{End}");
      await expect.element(lastRow).toBeInViewport({ ratio: 1 });
    });
  });

  test("the tab names the document, starred while it has changes no export took", async () => {
    const screen = await openEditor();
    await expect.poll(() => document.title).toBe("contract.pdf · squid-pdf");
    await changeSpan(screen, "is here");
    await expect.poll(() => document.title).toBe("* contract.pdf · squid-pdf");
  });
});

describe("the bar", () => {
  test("says when the document couldn't be opened again, where the document's name is", async () => {
    const unreachable = "We can't work on files right now. Try again in a few minutes.";
    vi.mocked(pageImage).mockRejectedValueOnce(new ProblemError(aProblem(404, "Gone")));
    vi.mocked(stillThere).mockRejectedValueOnce(new ProblemError(aProblem(503, unreachable)));
    const screen = await openEditor();
    await expect.element(screen.getByRole("banner").getByText(unreachable)).toBeVisible();
    await expect.element(screen.getByRole("status")).toHaveTextContent(unreachable);
    const shown = screen
      .getByText(unreachable)
      .elements()
      .filter((element) => !element.closest("[role=status]"));
    expect(shown).toHaveLength(1);
    await inWindow(900, 700, async () => {
      const exportButton = screen.getByRole("button", { name: /Export/ }).element();
      expect(exportButton.getBoundingClientRect().height).toBeLessThan(40);
    });
  });

  test("before any change, it counts the places an edit will use a similar font, warned; then the changes", async () => {
    const screen = await openEditor({ doc: ARIAL_DOC });
    const bar = screen.getByRole("banner");
    await expect.element(bar.getByText("will use a similar font", { exact: false })).toBeVisible();
    expect(bar.getByText("will use a similar font", { exact: false }).element().textContent).toBe(
      "Edits in 1 place will use a similar font",
    );
    const warn = bar.element().appendChild(document.createElement("span"));
    warn.style.color = "var(--warn)";
    const warned = bar.getByText("Edits in 1 place will use a similar font", { exact: true });
    expect(getComputedStyle(warned.element()).color).toBe(getComputedStyle(warn).color);
    warn.remove();
    await changeSpan(screen, "was there");
    await expect.element(bar.getByText("1 change", { exact: false })).toBeVisible();
    await expect.element(bar.getByText("will use a similar font", { exact: false })).not.toBeInTheDocument();
  });

  test("the count opens where an edit won't match, grouped by font; Escape shuts it, focus back on the count", async () => {
    const screen = await openEditor({ doc: ARIAL_DOC });
    const count = screen.getByRole("button", { name: "Edits in 1 place will use a similar font" });
    await count.click();
    const list = screen.getByRole("dialog", { name: "Where edits won't match" });
    await expect.element(list.getByRole("heading", { name: "In a similar font" })).toBeVisible();
    await expect.element(list.getByText("Arial", { exact: true })).toBeVisible();
    await expect.element(list.getByText("1 place", { exact: true })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(list).not.toBeInTheDocument();
    await expect.element(count).toHaveFocus();

    await changeSpan(screen, "was there");
    await screen.getByRole("button", { name: /in a similar font$/ }).click();
    await expect.element(screen.getByRole("dialog").getByText("Arial", { exact: true })).toBeVisible();
  });

  test("a row's eye marks its places on the page, shutting the list that would lie over them, until it's pressed again", async () => {
    const screen = await openEditor({ doc: ARIAL_DOC });
    await screen.getByRole("button", { name: "Edits in 1 place will use a similar font" }).click();
    const eye = screen.getByRole("button", { name: "Show the places in Arial on the page" });
    const marked = () => document.querySelectorAll(`[data-shown]`).length;
    expect(marked()).toBe(0);

    await eye.click();
    await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
    await expect.poll(marked).toBe(1);
    const count = screen.getByRole("button", { name: "Edits in 1 place will use a similar font (shown on the page)" });
    await count.click();
    const shown = screen.getByRole("button", { name: "Show the places in Arial on the page" });
    await expect.element(shown).toHaveAttribute("aria-pressed", "true");
    await shown.click();
    await expect.poll(marked).toBe(0);
    await expect.element(screen.getByRole("dialog")).toBeInTheDocument();
  });
});

describe("export, started on the way to pressing it", () => {
  const PDF = { pdf: new Blob(["%PDF-"], { type: "application/pdf" }), skipped: [], notices: [] };

  beforeEach(() => {
    vi.mocked(exportPdf).mockReset().mockResolvedValue(PDF);
  });

  /** Moved onto the file's name first: Chrome hovers what's drawn under a still pointer, which may be where Export is now. */
  async function drawn() {
    const screen = await openEditor();
    await screen.getByText("contract.pdf").hover();
    return screen;
  }

  test("starts once the pointer rests on Export, and the press takes it: one export, downloaded", async () => {
    const screen = await drawn();
    await changeSpan(screen, "is here");
    const exportButton = screen.getByRole("button", { name: /^Export/ });
    await exportButton.hover();
    await vi.waitFor(() => expect(exportPdf).toHaveBeenCalledTimes(1));
    expect(vi.mocked(exportPdf).mock.calls[0]?.[1]).toEqual([aReplace(span.id, "is here")]);

    await exportButton.click();
    await expect.element(screen.getByText("Downloaded contract, edited.pdf.").first()).toBeVisible();
    expect(exportPdf).toHaveBeenCalledTimes(1);
  });

  test("one started before another change isn't taken: the press exports the edits as they are", async () => {
    const screen = await drawn();
    await changeSpan(screen, "is here");
    await screen.getByRole("button", { name: /^Export/ }).hover();
    await vi.waitFor(() => expect(exportPdf).toHaveBeenCalledTimes(1));
    await screen.getByRole("button", { name: "Fonts" }).hover();

    await editMark(screen, "is here");
    await screen.getByRole("textbox").fill("is there");
    await userEvent.keyboard("{Enter}");
    await screen.getByRole("button", { name: /^Export/ }).click();
    await expect.element(screen.getByText("Downloaded contract, edited.pdf.").first()).toBeVisible();
    expect(exportPdf).toHaveBeenCalledTimes(2);
    expect(vi.mocked(exportPdf).mock.calls[1]?.[1]).toEqual([aReplace(span.id, "is there")]);
  });
});

describe("export from the keyboard", () => {
  const PDF = { pdf: new Blob(["%PDF-"], { type: "application/pdf" }), skipped: [], notices: [] };
  const TWO_PAGES = aDoc({ spans: [span], fonts: [aFont("Times-Roman")], pages: [A4, A4] });

  /** An export that answers only when told to, so the test sees the screen while the file is made. */
  function heldExport() {
    let answer: () => void = () => undefined;
    const held = new Promise<typeof PDF>((resolve) => {
      answer = () => resolve(PDF);
    });
    vi.mocked(exportPdf).mockReset().mockReturnValue(held);
    return () => answer();
  }

  test("Enter on Export leaves focus on it: off while the file is made, where a second Enter asks for nothing, and on again after", async () => {
    const answer = heldExport();
    const screen = await openEditor();
    const exportButton = screen.getByRole("button", { name: /^Export/ });
    await expect.element(exportButton).toBeInTheDocument();
    exportButton.element().focus();
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(exportPdf).toHaveBeenCalledTimes(1));
    await expect.element(exportButton).toHaveFocus();
    await expect.element(exportButton).toHaveAttribute("aria-disabled", "true");
    await userEvent.keyboard("{Enter}");

    answer();
    await expect.element(screen.getByText("Downloaded contract.pdf.").first()).toBeVisible();
    await expect.element(exportButton).toHaveFocus();
    await expect.element(exportButton).not.toHaveAttribute("aria-disabled");
    expect(exportPdf).toHaveBeenCalledTimes(1);
  });

  test("Enter on Split here leaves focus on it, while its files are made and after", async () => {
    const answer = heldExport();
    const screen = await openEditor({ doc: TWO_PAGES });
    const splitHere = await drawnButton(screen, "Split after page 1");
    splitHere.element().focus();
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(exportPdf).toHaveBeenCalledTimes(1));
    await expect.element(splitHere).toHaveFocus();

    answer();
    await expect.element(screen.getByText("Downloaded contract, page 2.pdf.").first()).toBeVisible();
    await expect.element(splitHere).toHaveFocus();
  });

  test("Cmd+S while typing keeps the words, exports them, and gives focus back to their line", async () => {
    vi.mocked(exportPdf).mockReset().mockResolvedValue(PDF);
    const screen = await openEditor();
    await typeInSpan(screen, "is here");
    await userEvent.keyboard("{Control>}s{/Control}");
    await expect.element(screen.getByText("Downloaded contract, edited.pdf.").first()).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "is here" })).toHaveFocus();
    expect(vi.mocked(exportPdf).mock.calls[0]?.[1]).toEqual([aReplace(span.id, "is here")]);
  });
});

describe("an emptied span", () => {
  test("the chip says it can't be left empty, and Enter keeps the field open", async () => {
    const screen = await openEditor();
    await changeSpan(screen, "");
    await expect.element(screen.getByText(SENTENCES.empty).first()).toBeVisible();
    await expect.element(screen.getByRole("status")).toHaveTextContent(SENTENCES.empty);
    await expect.element(screen.getByRole("textbox")).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(screen.getByRole("textbox")).not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "was here" })).toHaveFocus();
  });
});

describe("redaction", () => {
  async function redactLine(screen: RenderResult) {
    const mark = await drawnButton(screen);
    mark.element().focus();
    await userEvent.keyboard("{Control>}{Backspace}{/Control}");
    return screen.getByRole("button", { name: "was here (redacted)" });
  }

  test("Cmd+Delete redacts the span, and editing it asks first, beside it: Escape keeps it, Edit anyway opens it", async () => {
    const screen = await openEditor();
    const redacted = await redactLine(screen);
    await expect.element(redacted).toHaveFocus();
    await expect.element(screen.getByRole("status")).toHaveTextContent(fill(SENTENCES.redacted, { text: "was here" }));

    await userEvent.keyboard("{Enter}");
    const asked = screen.getByRole("group", { name: SENTENCES.undo_redaction });
    await expect.element(asked).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Keep redaction" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(asked).not.toBeInTheDocument();
    await expect.element(redacted).toHaveFocus();

    await userEvent.keyboard("{Enter}");
    await screen.getByRole("button", { name: "Edit anyway" }).click();
    await expect.element(screen.getByRole("textbox", { name: "Change “was here”" })).toHaveFocus();
  });

  test("redoing a redaction whose question was open brings it back and asks nothing", async () => {
    const screen = await openEditor();
    const redacted = await redactLine(screen);
    await userEvent.keyboard("{Enter}");
    const asked = screen.getByRole("group", { name: SENTENCES.undo_redaction });
    await expect.element(asked).toBeVisible();

    await userEvent.keyboard("{Control>}z{/Control}");
    await expect.element(asked).not.toBeInTheDocument();
    await userEvent.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");

    await expect.element(redacted).toBeVisible();
    await expect.element(asked).not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "Keep redaction" })).not.toBeInTheDocument();
  });

  const MEASURED = aDoc({ spans: [span], fonts: [aFont("Times-Roman", { glyphs: LETTERS })] });
  const HERE_REDACTED = `was here ${fill(SENTENCES.redacted, { text: "here" })}`;

  async function redactHere(screen: RenderResult) {
    await editMark(screen);
    const field = screen.getByRole("textbox", { name: "Change “was here”" });
    await expect.element(field).toHaveFocus();
    selectIn(field.element(), 5, 7);
    await userEvent.keyboard("{Control>}{Backspace}{/Control}");
    const redacted = screen.getByRole("button", { name: HERE_REDACTED });
    await expect.element(redacted).toHaveFocus();
    return { field, redacted };
  }

  test("its words still in the file, the line under it is the warning's colour under keyboard focus (Rule 3)", async () => {
    vi.mocked(renderStrips).mockResolvedValue(UNREMOVED);
    const screen = await openEditor({ doc: MEASURED });
    const { redacted } = await redactHere(screen);

    await expect.element(redacted).toHaveAttribute("data-focus-visible");
    await expect.poll(() => document.querySelector("[data-unredacted]")).not.toBeNull();
    expect(getComputedStyle(redacted.element(), "::after").backgroundColor).toBe(colorOf("--mark-warn"));
    const run = document.querySelector("[data-unredacted]") as Element;
    expect(getComputedStyle(run).boxShadow).toContain(colorOf("--mark-warn"));
    expect(getComputedStyle(run).boxShadow).not.toContain(colorOf("--mark-change"));
  });

  test("hovered, its words still in the file, it takes the warning's wash, never the pencil's (Rule 3)", async () => {
    vi.mocked(renderStrips).mockResolvedValue(UNREMOVED);
    const screen = await openEditor({ doc: MEASURED });
    const { redacted } = await redactHere(screen);
    await expect.poll(() => document.querySelector("[data-unredacted]")).not.toBeNull();

    await redacted.hover();
    await expect.element(redacted).toHaveAttribute("data-hovered");
    expect(getComputedStyle(redacted.element()).backgroundColor).toBe(colorOf("--mark-warn-soft"));
  });

  test("what the erase did to the rest of the line shows under the bar as soon as it's drawn, and is heard", async () => {
    const moved = "Redacting “here” on page 1 moved the rest of its line, so it won't look quite as it did.";
    vi.mocked(renderStrips).mockResolvedValue(
      aReply({
        redactions: { s1: aRedaction({ message: moved }) },
        notices: [aSpanNotice(moved, "s1")],
      }),
    );
    const screen = await openEditor({ doc: MEASURED });
    await redactHere(screen);

    await expect.element(screen.getByText(moved, { exact: true }).first()).toBeVisible();
    await expect.element(screen.getByRole("status")).toHaveTextContent(moved);
  });

  test.each([
    { what: "a letter typed inside the line", at: [3, 3], typed: "wasXY here" },
    { what: "a word typed over a selection", at: [0, 3], typed: "XY here" },
  ])("Edit anyway after $what keeps it, the caret after it", async ({ at: [start = 0, end = 0], typed }) => {
    const screen = await openEditor({ doc: MEASURED });
    const { field } = await redactHere(screen);
    await userEvent.keyboard("{Enter}");
    await expect.element(field).toHaveFocus();
    (field.element() as HTMLInputElement).setSelectionRange(start, end);
    await userEvent.keyboard("X");
    await screen.getByRole("button", { name: "Edit anyway" }).click();
    await expect.element(field).toHaveFocus();
    await userEvent.keyboard("Y");
    await expect.element(field).toHaveValue(typed);
  });

  test("Ctrl+Backspace while typing deletes in the field, as it does anywhere, and redacts nothing", async () => {
    const screen = await openEditor();
    const mark = await drawnButton(screen);
    mark.element().focus();
    await userEvent.keyboard("{Enter}{ArrowRight} now");
    await userEvent.keyboard("{Control>}{Backspace}{/Control}");
    await expect.element(screen.getByRole("textbox", { name: "Change “was here”" })).toHaveFocus();
    await expect.element(screen.getByRole("button", { name: "was here (redacted)" })).not.toBeInTheDocument();
  });
});

describe("leaving the page", () => {
  const leave = () => {
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    return leaving.defaultPrevented;
  };

  test("asks first only while edits since the last export aren't persisted in this browser yet", async () => {
    let persisted: () => void = () => undefined;
    vi.mocked(persistState).mockReturnValueOnce(new Promise((resolve) => (persisted = resolve)));
    const screen = await openEditor();
    await drawnButton(screen);
    expect(leave()).toBe(false);
    await changeSpan(screen, "is here");
    expect(leave()).toBe(true);
    persisted();
    await vi.waitFor(() => expect(leave()).toBe(false));
  });
});

describe("undo and redo", () => {
  test("are heard, the same words again too, and bring their span into view while focus stays", async () => {
    const far = aSpan({ ...span, page: 2 });
    const doc = aDoc({ spans: [far], fonts: [aFont("Times-Roman")], pages: [A4, A4, A4] });
    const screen = await openEditor({ doc });
    screen.getByRole("region", { name: "Page 3" }).element().scrollIntoView();
    await changeSpan(screen, "is here");
    await userEvent.keyboard("{Control>}z{/Control}");
    const status = screen.getByRole("status");
    await expect.element(status).toHaveTextContent(fill(SENTENCES.back_to, { text: "was here" }));
    const firstAnnouncement = status.element().firstElementChild;

    await userEvent.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
    await expect.element(status).toHaveTextContent(fill(SENTENCES.changed_to, { text: "is here" }));
    const focused = document.activeElement;
    window.scrollTo(0, 0);
    await userEvent.keyboard("{Control>}z{/Control}");

    await expect.element(status).toHaveTextContent(fill(SENTENCES.back_to, { text: "was here" }));
    expect(status.element().firstElementChild).not.toBe(firstAnnouncement);
    await vi.waitFor(() => expect(window.scrollY).toBeGreaterThan(0));
    expect(document.activeElement).toBe(focused);
  });

  test("on a change's margin note, Cmd+Z sends focus to its span as the note goes, as pressing the note does", async () => {
    const screen = await openEditor();
    await changeSpan(screen, "is here");
    const note = await drawnButton(screen, "Undo: “is here” goes back to “was here”");
    note.element().focus();
    await userEvent.keyboard("{Control>}z{/Control}");

    await expect.element(note).not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "was here" })).toHaveFocus();
  });

  test("a change put back from its margin note is the last thing done: Cmd+Z brings it back where it was, and Cmd+Shift+Z puts it back again", async () => {
    const at = (y: number) => ({ x0: 72, y0: y, x1: 200, y1: y + 24 });
    const lines = ["dated", "order", "fee"].map((id, index) => aSpan({ id, size: 20, bbox: at(100 + 40 * index) }));
    const doc = aDoc({ spans: lines, fonts: [aFont("Times-Roman", { glyphs: LETTERS })] });
    const screen = await openEditor({ doc });
    for (const { id, text } of lines) {
      await editMark(screen, text, { exact: true });
      await screen.getByRole("textbox", { name: `Change “${text}”` }).fill(`now ${id}`);
      await userEvent.keyboard("{Enter}");
    }
    const changes = lines.map(({ id }) => aReplace(id, `now ${id}`));
    const note = screen.getByRole("button", { name: "Undo: “now order” goes back to “was order”" });
    const status = screen.getByRole("status");
    const count = (shown: string) => screen.getByRole("banner").getByText(shown);
    await expect.element(count("3 changes")).toBeVisible();

    await note.click();
    await expect.element(status).toHaveTextContent(fill(SENTENCES.put_back, { text: "was order" }));
    await expect.element(count("2 changes")).toBeVisible();

    await userEvent.keyboard("{Control>}z{/Control}");
    await expect.element(status).toHaveTextContent(fill(SENTENCES.changed_to, { text: "now order" }));
    await expect.element(note).toBeVisible();
    await expect.element(count("3 changes")).toBeVisible();
    await expect.poll(lastRendered).toEqual(changes);

    await userEvent.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
    await expect.element(status).toHaveTextContent(fill(SENTENCES.back_to, { text: "was order" }));
    await expect.element(note).not.toBeInTheDocument();
    await expect.element(count("2 changes")).toBeVisible();
    await expect.poll(lastRendered).toEqual([aReplace("dated", "now dated"), aReplace("fee", "now fee")]);
  });
});

async function attachThroughFonts(screen: RenderResult, file = FONT_FILE) {
  await screen.getByRole("button", { name: "Fonts" }).click();
  await expect.element(screen.getByRole("button", { name: "Use your copy of Arial" })).toBeVisible();
  const chooser = screen.getByRole("dialog").element().querySelector("input[type=file]");
  if (!(chooser instanceof HTMLInputElement)) throw new Error("no file input in the fonts list");
  await userEvent.upload(chooser, file);
}

describe("the user's own copy of a font", () => {
  test("is offered while typing only once a letter typed is one the font can't draw", async () => {
    const screen = await openEditor({ doc: ARIAL_DOC, name: "letter.pdf" });

    await typeInSpan(screen, "was there");
    await expect.element(screen.getByRole("button", { name: "Use your copy" })).not.toBeInTheDocument();
    await screen.getByRole("textbox").fill("was Yes");
    await expect.element(screen.getByRole("button", { name: "Use your copy" })).toBeVisible();
  });

  test("a font file dropped on the field is the user's copy of the span's font", async () => {
    vi.mocked(putFont).mockResolvedValue(USERS_COPY);
    const screen = await openEditor({ doc: ARIAL_DOC, name: "letter.pdf" });
    await typeInSpan(screen, "was Yes");

    dropFontOn(screen.getByRole("textbox").element(), FONT_FILE);

    await vi.waitFor(() => expect(putFont).toHaveBeenCalledWith(ARIAL_DOC.id, "Arial", FONT_FILE));
  });

  test("attached, its font draws the span and nothing pops up to say so", async () => {
    vi.mocked(putFont).mockResolvedValue(USERS_COPY);
    const screen = await openEditor({ doc: ARIAL_DOC, name: "letter.pdf" });

    await attachThroughFonts(screen);

    expect(putFont).toHaveBeenCalledWith(ARIAL_DOC.id, "Arial", FONT_FILE);
    await expect.element(screen.getByRole("button", { name: "Remove your copy of Arial" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Remove your copy of Arial" })).toHaveFocus();
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  });

  test("refused, the server's sentence shows beside the font, warned", async () => {
    vi.mocked(putFont).mockRejectedValue(new ProblemError(aProblem(422, MISMATCH)));
    const screen = await openEditor({ doc: ARIAL_DOC, name: "letter.pdf" });

    await attachThroughFonts(screen);

    await expect.element(screen.getByRole("dialog").getByText(MISMATCH)).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Remove your copy of Arial" })).not.toBeInTheDocument();
  });
});

describe("a font's muted warning", () => {
  const SUBSET = aFont("LiberationSans", { look_alike: "Liberation Sans Regular", glyphs: LETTERS });
  const SUBSET_DOC = aDoc({ spans: [{ ...span, font: "LiberationSans" }], fonts: [SUBSET] });

  async function muteWhileTyping(screen: RenderResult) {
    await typeInSpan(screen, "was Q");
    await screen.getByRole("button", { name: "Don't show again for this font" }).click();
  }

  test("is announced by the name the Fonts list shows", async () => {
    const screen = await openEditor({ doc: SUBSET_DOC });
    await muteWhileTyping(screen);
    await expect
      .element(screen.getByRole("status"))
      .toHaveTextContent(fill(SENTENCES.warning_muted, { font: "Liberation Sans" }));
  });

  test("can be turned back on from the Fonts list, though the font isn't warned about at rest", async () => {
    const screen = await openEditor({ doc: SUBSET_DOC });
    await screen.getByRole("button", { name: "Fonts" }).click();
    await expect.element(screen.getByText("Liberation Sans")).toBeVisible();
    await expect.element(screen.getByRole("checkbox", { name: "Warn before each edit" })).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");

    await muteWhileTyping(screen);
    await userEvent.keyboard("{Escape}");
    await screen.getByRole("button", { name: "Fonts" }).click();
    const warns = screen.getByRole("checkbox", { name: "Warn before each edit" });
    await expect.element(warns).not.toBeChecked();

    await screen.getByText("Warn before each edit").click();
    await expect.element(warns).toBeChecked();
    await userEvent.keyboard("{Escape}");
    await typeInSpan(screen, "was Q");
    await expect.element(screen.getByRole("button", { name: "Don't show again for this font" })).toBeVisible();
  });
});

async function settledSlip() {
  await new Promise(requestAnimationFrame);
  await new Promise(requestAnimationFrame);
  await animationsDone();
  return document.querySelector("[data-slip]")?.getBoundingClientRect() ?? new DOMRect();
}

function stickyFootOf(screen: RenderResult) {
  const top = screen.getByRole("banner").element().parentElement;
  if (top === null) return Infinity;
  return Math.max(...[top, ...top.children].map((box) => box.getBoundingClientRect().bottom));
}

function windowFootUnder(slip: DOMRect, screen: RenderResult) {
  const foot = window.visualViewport?.height ?? window.innerHeight;
  const zoom = screen.getByRole("group", { name: "Zoom" }).element().getBoundingClientRect();
  return slip.left < zoom.right && slip.right > zoom.left ? Math.min(foot, zoom.top) : foot;
}

function scrollFootTo(element: Element, y: number) {
  window.scrollBy(0, element.getBoundingClientRect().bottom - y);
}

async function openFieldOn(screen: RenderResult, mark: Element) {
  if (!(mark instanceof HTMLElement)) throw new Error("no mark");
  mark.focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByRole("textbox")).toHaveFocus();
}

describe("a slip near the window's foot", () => {
  beforeAll(() => learnDateLanguages());
  // What the window reports going wrong, as it does a slip's observer started again mid-delivery.
  const reported: string[] = [];
  const report = (event: ErrorEvent) => reported.push(event.message);
  beforeEach(() => {
    reported.length = 0;
    window.addEventListener("error", report);
  });
  afterEach(() => {
    window.removeEventListener("error", report);
    expect(reported).toEqual([]);
  });

  const low = aSpan({ id: "low", text: "was low", size: 20, bbox: { x0: 72, y0: 640, x1: 152, y1: 664 } });
  const LOW = { ...aDoc({ spans: [low], fonts: [aFont("Times-Roman", { glyphs: LETTERS })] }), pages: [A4, A4] };

  test.each([
    [1440, 900],
    [390, 667],
  ])(
    "at %d px, hangs under its line while the window has room there, and the page doesn't move",
    async (width, height) => {
      await inWindow(width, height, async () => {
        const screen = await openEditor({ doc: LOW });
        const mark = await drawnButton(screen, "was low");
        scrollFootTo(mark.element(), height / 3);
        const scrolled = window.scrollY;
        await openFieldOn(screen, mark.element());

        const slip = await settledSlip();
        expect(slip.top).toBeGreaterThanOrEqual(screen.getByRole("textbox").element().getBoundingClientRect().bottom);
        expect(slip.bottom).toBeLessThanOrEqual(windowFootUnder(slip, screen));
        expect(window.scrollY).toBe(scrolled);
      });
    },
  );

  test.each([
    [1440, 900],
    [390, 667],
  ])(
    "at %d px, opens over its line when the window has no room under it, whole in the window, and the page doesn't move",
    async (width, height) => {
      await inWindow(width, height, async () => {
        const screen = await openEditor({ doc: LOW });
        const mark = await drawnButton(screen, "was low");
        scrollFootTo(mark.element(), height - 60);
        const scrolled = window.scrollY;
        await openFieldOn(screen, mark.element());

        const slip = await settledSlip();
        expect(slip.bottom).toBeLessThanOrEqual(screen.getByRole("textbox").element().getBoundingClientRect().top);
        expect(slip.top).toBeGreaterThanOrEqual(stickyFootOf(screen));
        expect(window.scrollY).toBe(scrolled);
      });
    },
  );

  async function openWithRoomOnNeitherSide() {
    const screen = await openEditor({ doc: LOW });
    const mark = await drawnButton(screen, "was low");
    scrollFootTo(mark.element(), 190);
    await openFieldOn(screen, mark.element());
    return screen;
  }

  test("on a phone, with room on neither side of its line, is brought into view under it, clear of the bar and the zoom control", async () => {
    await inWindow(390, 320, async () => {
      const screen = await openWithRoomOnNeitherSide();

      const slip = await settledSlip();
      const field = screen.getByRole("textbox").element().getBoundingClientRect();
      expect(slip.top).toBeGreaterThanOrEqual(field.bottom);
      expect(field.top).toBeGreaterThanOrEqual(stickyFootOf(screen));
      expect(slip.bottom).toBeLessThanOrEqual(windowFootUnder(slip, screen));
    });
  });
});

describe("deleting a page", () => {
  const at = (y: number) => ({ x0: 72, y0: y, x1: 200, y1: y + 24 });
  const FOUR = aDoc({
    spans: [
      aSpan({ id: "one", text: "here on one", size: 20, bbox: at(100) }),
      aSpan({ id: "three", text: "here on three", size: 20, page: 2, bbox: at(100) }),
      aSpan({ id: "also", text: "also on three", size: 20, page: 2, bbox: at(140) }),
    ],
    fonts: [aFont("Times-Roman", { glyphs: LETTERS })],
    pages: [A4, A4, A4, A4],
  });
  const deleteButton = (screen: RenderResult, shownNumber: number) =>
    screen.getByRole("button", { name: `Delete page ${shownNumber}`, exact: true });
  const slip = (screen: RenderResult, shownNumber: number) =>
    screen.getByRole("main").getByText(`Page ${shownNumber} is left out of the download`, { exact: true });

  async function changeLine(screen: RenderResult, { region = "Page 3", name = "", text = "" }) {
    screen.getByRole("region", { name: region, exact: true }).element().scrollIntoView();
    await editMark(screen, name, { exact: true });
    await screen.getByRole("textbox", { name: `Change “${name}”` }).fill(text);
    await userEvent.keyboard("{Enter}");
  }

  test("leaves a slip in the page's place with Put back focused, and the bar counts the download's pages", async () => {
    const screen = await openEditor({ doc: FOUR });
    await deleteButton(screen, 3).click();
    await expect.element(slip(screen, 3)).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Put back page 3", exact: true })).toHaveFocus();
    await expect.element(screen.getByRole("status")).toHaveTextContent("Page 3 is left out of the download");
    window.scrollTo(0, 0);
    await expect.element(screen.getByRole("banner").getByText("Page 1 of 3")).toBeVisible();
    await expect.element(screen.getByRole("banner").getByText("1 change")).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: /^Page \d$/ }).elements()).toHaveLength(3);
    await expect.element(deleteButton(screen, 3)).toBeInTheDocument();
    await expect.element(deleteButton(screen, 4)).not.toBeInTheDocument();
  });

  test("each slip says which page is left out, in its text, its Put back button and the announcement", async () => {
    const screen = await openEditor({ doc: FOUR });
    await deleteButton(screen, 4).click();
    await deleteButton(screen, 2).click();
    await expect.element(screen.getByRole("status")).toHaveTextContent("Page 2 is left out of the download");
    await expect.element(slip(screen, 2)).toBeVisible();
    await expect.element(slip(screen, 3)).toBeVisible();
    const second = screen.getByRole("button", { name: "Put back page 2", exact: true });
    const third = screen.getByRole("button", { name: "Put back page 3", exact: true });
    await expect.element(second).toHaveFocus();
    await expect.element(third).toBeVisible();

    await third.click();
    await expect.element(screen.getByRole("status")).toHaveTextContent("Page 3 is back in the download");
    await expect.element(slip(screen, 3)).not.toBeInTheDocument();
    await expect.element(second).toBeVisible();
  });

  test("its edits leave the changes' count, and Cmd+Z puts it back with them, focus on its button", async () => {
    const screen = await openEditor({ doc: FOUR });
    await changeLine(screen, { region: "Page 1", name: "here on one", text: "now on one" });
    await changeLine(screen, { name: "here on three", text: "now on three" });
    await changeLine(screen, { name: "also on three", text: "now also on three" });
    await expect.element(screen.getByRole("banner").getByText("3 changes")).toBeVisible();
    await deleteButton(screen, 3).click();
    await expect.element(screen.getByRole("banner").getByText("2 changes")).toBeVisible();

    await userEvent.keyboard("{Control>}z{/Control}");
    await expect.element(slip(screen, 3)).not.toBeInTheDocument();
    await expect.element(screen.getByRole("banner").getByText("3 changes")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "now on three", exact: true })).toBeInTheDocument();
    await expect.element(deleteButton(screen, 3)).toHaveFocus();
    await expect.element(screen.getByRole("status")).toHaveTextContent("Page 3 is back in the download");
  });

  test("before any change, its places leave the count of where an edit won't match, and Put back and Cmd+Z bring them", async () => {
    const arial = (id: string, page: number, y: number) =>
      aSpan({ ...ARIAL_SPAN, id, text: `line ${id}`, page, bbox: at(y) });
    const doc = {
      ...FOUR,
      spans: [arial("a", 0, 100), arial("b", 1, 100), arial("c", 1, 140), arial("d", 2, 100)],
      fonts: [NAMED],
    };
    const screen = await openEditor({ doc });
    const bar = screen.getByRole("banner");
    await expect.element(bar.getByText("Edits in 4 places will use a similar font")).toBeVisible();

    await deleteButton(screen, 2).click();
    await expect.element(bar.getByText("Edits in 2 places will use a similar font")).toBeVisible();
    await screen.getByRole("button", { name: "Edits in 2 places will use a similar font" }).click();
    await expect.element(screen.getByRole("dialog").getByText("2 places", { exact: true })).toBeVisible();
    await userEvent.keyboard("{Escape}");

    await screen.getByRole("button", { name: "Put back page 2", exact: true }).click();
    await expect.element(bar.getByText("Edits in 4 places will use a similar font")).toBeVisible();
    await deleteButton(screen, 2).click();
    await expect.element(bar.getByText("Edits in 2 places will use a similar font")).toBeVisible();
    await userEvent.keyboard("{Control>}z{/Control}");
    await expect.element(bar.getByText("Edits in 4 places will use a similar font")).toBeVisible();
    await userEvent.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
    await expect.element(bar.getByText("Edits in 2 places will use a similar font")).toBeVisible();
  });

  test("find leaves it out of the count, and Change all leaves its words as they were", async () => {
    const screen = await openEditor({ doc: FOUR });
    await deleteButton(screen, 3).click();
    const bar = await findWords(screen, "here");
    await expect.element(bar.getByText("1 place will look identical")).toBeVisible();
    await screen.getByRole("textbox", { name: "Change to" }).fill("there");
    await screen.getByRole("button", { name: "Change all" }).click();
    await expect.element(bar.getByText(/^Changed 1 place/)).toBeVisible();
    screen.getByRole("region", { name: "Page 1", exact: true }).element().scrollIntoView();
    await expect.element(screen.getByRole("button", { name: "there on one", exact: true })).toBeInTheDocument();

    await screen.getByRole("button", { name: "Put back page 3", exact: true }).click();
    await changeLine(screen, { name: "here on three", text: "here on three, put back" });
  });

  test("a page gone to by its tick takes focus itself, so Space or Enter there deletes nothing", async () => {
    const screen = await openEditor({ doc: FOUR });
    await screen.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: "Page 3" }).click();
    const region = screen.getByRole("region", { name: "Page 3", exact: true });
    await expect.poll(() => region.element().getBoundingClientRect().top).toBeLessThan(window.innerHeight / 2);
    await expect.element(deleteButton(screen, 3)).toBeVisible();

    await userEvent.keyboard(" ");
    await expect.element(slip(screen, 3)).not.toBeInTheDocument();
    await userEvent.keyboard("{Enter}");
    await expect.element(slip(screen, 3)).not.toBeInTheDocument();
    await expect.element(region).toHaveFocus();
  });

  test("the last page left can't be deleted", async () => {
    const screen = await openEditor({ doc: { ...FOUR, pages: [A4, A4] } });
    await expect.element(deleteButton(screen, 2)).toBeEnabled();
    await deleteButton(screen, 1).click();
    await expect.element(deleteButton(screen, 1)).toBeDisabled();
  });
});

describe("a file dropped on the editor", () => {
  function dropOnPage(files: File[]): boolean {
    const data = new DataTransfer();
    for (const file of files) data.items.add(file);
    const drop = new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true });
    document.body.dispatchEvent(drop);
    return drop.defaultPrevented;
  }
  const PDF = new File(["%PDF-"], "invoice.pdf", { type: "application/pdf" });

  test("never reaches the browser; a PDF opens, but not over changes no export has taken, and a font says where it goes", async () => {
    const onOpen = vi.fn();
    const screen = await openEditor({ onOpen });
    await drawnButton(screen);
    expect(dropOnPage([PDF])).toBe(true);
    expect(onOpen).toHaveBeenCalledWith(PDF);

    await changeSpan(screen, "is here");
    expect(dropOnPage([PDF])).toBe(true);
    expect(onOpen).toHaveBeenCalledTimes(1);
    const lost = "Export your changes first, or undo them: opening another PDF here would lose them.";
    await expect.element(screen.getByText(lost).first()).toBeVisible();
    await expect.element(screen.getByRole("status")).toHaveTextContent(lost);

    expect(dropOnPage([new File(["font"], "arial.ttf", { type: "font/ttf" })])).toBe(true);
    await expect.element(screen.getByText(/^Only a PDF can be dropped here/).first()).toBeVisible();
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});

describe("find and replace", () => {
  test("Cmd+F opens find with focus in it; it counts, changes all, and Escape gives focus back to Find", async () => {
    const screen = await openEditor();
    await drawnButton(screen);
    await userEvent.keyboard("{Control>}f{/Control}");
    const find = screen.getByRole("textbox", { name: "Find" });
    await expect.element(find).toHaveFocus();

    await userEvent.keyboard("here");
    await expect.element(screen.getByRole("search").getByText("1 place will look identical")).toBeVisible();
    await screen.getByRole("textbox", { name: "Change to" }).fill("there");
    await screen.getByRole("button", { name: "Change all" }).click();
    await expect.element(screen.getByRole("button", { name: "was there" })).toBeInTheDocument();
    await expect.element(screen.getByRole("search").getByText(/^Changed 1 place/)).toBeVisible();

    await screen.getByRole("textbox", { name: "Find" }).click();
    await userEvent.keyboard("{Escape}");
    await expect.element(screen.getByRole("search")).not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: /^Find/ })).toHaveFocus();
  });

  test("after Change all, Cmd+Z where focus went puts the change back and Cmd+Shift+Z makes it again, until words are typed there", async () => {
    const screen = await openEditor();
    await drawnButton(screen);
    const bar = await findWords(screen, "here");
    const changeTo = bar.getByRole("textbox", { name: "Change to" });
    await changeTo.click();
    await userEvent.keyboard("there");
    await bar.getByRole("button", { name: "Change all" }).click();
    await expect.element(bar.getByText(/^Changed 1 place/)).toBeVisible();
    await expect.element(changeTo).toHaveFocus();

    await userEvent.keyboard("{Control>}z{/Control}");
    await expect.element(screen.getByRole("button", { name: "was here" })).toBeInTheDocument();
    await expect.element(changeTo).toHaveValue("there");
    await userEvent.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
    await expect.element(screen.getByRole("button", { name: "was there" })).toBeInTheDocument();

    await userEvent.keyboard("x");
    await expect.element(changeTo).toHaveValue("therex");
    await userEvent.keyboard("{Control>}z{/Control}");
    await expect.element(changeTo).toHaveValue("there");
    await expect.element(screen.getByRole("button", { name: "was there" })).toBeInTheDocument();
  });

  test("after Change all on several places, undo and redo say how many, as one step moves them all", async () => {
    const lower = aSpan({ id: "s2", text: "also here", size: 20, bbox: { x0: 72, y0: 300, x1: 152, y1: 324 } });
    const screen = await openEditor({ doc: aDoc({ spans: [span, lower], fonts: [aFont("Times-Roman")] }) });
    await drawnButton(screen);
    const bar = await findWords(screen, "here");
    await bar.getByRole("textbox", { name: "Change to" }).fill("there");
    await bar.getByRole("button", { name: "Change all" }).click();
    const status = screen.getByRole("status");
    await expect.element(status).toHaveTextContent("Changed 2 places.");

    await userEvent.keyboard("{Control>}z{/Control}");
    await expect.element(status).toHaveTextContent("Put back 2 places.");
    await userEvent.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
    await expect.element(status).toHaveTextContent("Changed 2 places.");
  });

  test("a double-click on Change all changes each place once, and it stays off until the count is back", async () => {
    const screen = await openEditor();
    await drawnButton(screen);
    const bar = await findWords(screen, "here");
    await bar.getByRole("textbox", { name: "Change to" }).fill("in here");
    const changeAll = bar.getByRole("button", { name: "Change all" });
    await expect.element(changeAll).toBeEnabled();
    // Both clicks land on the button: a double-click's second misses it where the count's new words move it.
    const button = changeAll.element() as HTMLButtonElement;
    button.click();
    button.click();
    await expect.element(screen.getByRole("button", { name: "was in here", exact: true })).toBeInTheDocument();
    await expect.element(bar.getByText(/^Changed 1 place/)).toBeVisible();
    await expect.element(changeAll).toBeDisabled();

    await bar.getByRole("textbox", { name: "Change to" }).fill("in there");
    await expect.element(bar.getByText(/^1 place will look/)).toBeVisible();
    await expect.element(changeAll).toBeEnabled();
  });

  /** React Aria's, in `usePress`: how long it waits for a press's click before making one, which a button that's off never takes. */
  const REACT_ARIA_CLICK_WAIT_MS = 80;

  /** Change all pressed once, so it's off, then pressed where it is, as a double-click's second click lands on it. */
  async function pressedWhileOff(screen: RenderResult) {
    const bar = await findWords(screen, "here");
    const changeTo = bar.getByRole("textbox", { name: "Change to" });
    await changeTo.fill("in here");
    const changeAll = bar.getByRole("button", { name: "Change all" });
    await changeAll.click();
    await expect.element(changeAll).toBeDisabled();
    await expect.element(changeTo).toHaveFocus();
    await changeAll.click({ force: true });
    return { bar, changeTo, changeAll };
  }

  test("a press on Change all while it's off leaves focus in the field it was in, and Escape there still closes find", async () => {
    const screen = await openEditor();
    await drawnButton(screen);
    const { bar, changeTo } = await pressedWhileOff(screen);
    await expect.element(changeTo).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(bar).not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: /^Find/ })).toHaveFocus();
  });

  test("a press on Change all while it's off doesn't cost it its next press, once the count is back", async () => {
    const screen = await openEditor();
    await drawnButton(screen);
    const { bar, changeTo, changeAll } = await pressedWhileOff(screen);
    const pressedAt = performance.now();
    await expect
      .poll(() => performance.now() - pressedAt, { timeout: REACT_ARIA_CLICK_WAIT_MS * 8 })
      .toBeGreaterThan(REACT_ARIA_CLICK_WAIT_MS * 2);
    await changeTo.fill("in there");
    await expect.element(bar.getByText(/^1 place will look/)).toBeVisible();
    await changeAll.click();
    await expect.element(screen.getByRole("button", { name: "was in in there", exact: true })).toBeInTheDocument();
  });

  test("Change all is off while every place found would be left empty, and the count says why", async () => {
    const screen = await openEditor();
    await drawnButton(screen);
    const bar = await findWords(screen, "was here");
    await bar.getByRole("textbox", { name: "Change to" }).fill(" ");
    await expect.element(bar.getByText("1 place can't be left empty")).toBeVisible();
    await expect.element(bar.getByRole("button", { name: "Change all" })).toBeDisabled();
  });

  test("Change all is off while every place found reads the new words already", async () => {
    const screen = await openEditor();
    await drawnButton(screen);
    const bar = await findWords(screen, "here");
    const changeAll = bar.getByRole("button", { name: "Change all" });
    await bar.getByRole("textbox", { name: "Change to" }).fill("there");
    await expect.element(changeAll).toBeEnabled();
    await bar.getByRole("textbox", { name: "Change to" }).fill("here");
    await expect.element(changeAll).toBeDisabled();
    await expect.element(bar.getByText("1 place will look identical")).toBeVisible();
  });

  test("Match case and Whole words are checkboxes beside the fields, and find again as they're ticked", async () => {
    const screen = await openEditor();
    await drawnButton(screen);
    const bar = await findWords(screen, "HER");
    await expect.element(bar.getByText("1 place will look identical")).toBeVisible();
    await bar.getByText("Match case").click();
    await expect.element(bar.getByRole("checkbox", { name: "Match case" })).toBeChecked();
    await expect.element(bar.getByText("Nothing matches")).toBeVisible();
    await bar.getByText("Match case").click();
    await bar.getByText("Whole words").click();
    await expect.element(bar.getByText("Nothing matches")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(bar).not.toBeInTheDocument();
  });
});

async function doubleClickPaper(screen: RenderResult, [x, y]: [number, number]) {
  const pageOne = screen.getByRole("region", { name: "Page 1" }).element();
  await expect.poll(() => pageOne.querySelector("img")).not.toBeNull();
  const layer = pageOne.querySelector("img")?.parentElement;
  if (layer == null) throw new Error("the page's layer holds its image");
  const shown = layer.getBoundingClientRect();
  const position = { x: (x / A4.width) * shown.width, y: (y / A4.height) * shown.height };
  await userEvent.dblClick(page.elementLocator(layer), { position });
  return { x: shown.left + position.x, y: shown.top + position.y };
}

async function addSigned(screen: RenderResult) {
  await doubleClickPaper(screen, [300, 300]);
  await userEvent.keyboard("Signed{Enter}");
  const mark = screen.getByRole("button", { name: "Signed" });
  await expect.element(mark).toHaveFocus();
  return mark;
}

function newTextSlip() {
  const slip = document.querySelector("[data-slip]");
  if (slip === null) throw new Error("no slip");
  return page.elementLocator(slip);
}

function selectIn(field: Element, start: number, end: number) {
  if (!(field instanceof HTMLInputElement)) throw new Error("no field");
  field.setSelectionRange(start, end);
}

function lastRendered() {
  return vi.mocked(renderStrips).mock.lastCall?.[1].edits ?? [];
}

describe("a line wider than the window, zoomed in", () => {
  const WORDS = "a line of words that runs wider than the window once the page is zoomed in a long way";
  const fonts = [aFont("Times-Roman", { glyphs: halfWideGlyphs("abcdefghijklmnopqrstuvwxyz ") })];
  const run = (id: string, text: string, [x0, x1]: [number, number]) =>
    aSpan({ id, text, size: 20, bbox: { x0, y0: 100, x1, y1: 124 } });
  const CUT = WORDS.indexOf("wider");
  const CUT_AT = 40 + (520 * CUT) / WORDS.length;
  const ONE_RUN = aDoc({ spans: [run("wide", WORDS, [40, 560])], fonts });
  const TWO_RUNS = aDoc({
    spans: [run("first", WORDS.slice(0, CUT), [40, CUT_AT]), run("rest", WORDS.slice(CUT), [CUT_AT, 560])],
    lines: [{ span_ids: ["first", "rest"], room_pt: 20 }],
    fonts,
  });

  test.each([
    ["one run", ONE_RUN],
    ["two runs", TWO_RUNS],
  ])(
    "a click on a word of %s opens its field where it was pressed, and the page stays where it was",
    async (_, doc) => {
      await inWindow(700, 600, async () => {
        const screen = await openEditor({ doc });
        const zoomIn = screen.getByRole("button", { name: "Zoom in", exact: true });
        for (let step = 0; step < 4; step++) await zoomIn.click();
        const pages = screen.getByRole("main").element();
        screen.getByRole("region", { name: "Page 1", exact: true }).element().scrollIntoView();
        const marked = await drawnButton(screen, WORDS, { exact: true });
        const mark = marked.element();
        expect(mark.getBoundingClientRect().width).toBeGreaterThan(window.innerWidth);
        // The line starts off the window to the left and ends off it to the right: focus would scroll to either.
        pages.scrollLeft += mark.getBoundingClientRect().left + 300;
        const scrolled = pages.scrollLeft;
        const pressed = mark.getBoundingClientRect().left + 340;

        await marked.click({ position: { x: 340, y: 10 } });
        const field = screen.getByRole("textbox");
        await expect.element(field).toHaveFocus();

        expect(pages.scrollLeft).toBe(scrolled);
        const shown = field.element().getBoundingClientRect();
        expect(shown.left).toBeLessThanOrEqual(pressed);
        expect(shown.right).toBeGreaterThan(pressed);
      });
    },
  );
});

describe("new text", () => {
  const red = aSpan({ ...span, color: [0.8, 0, 0] });
  const RED_DOC = aDoc({
    spans: [red],
    fonts: [aFont("Times-Roman", { glyphs: halfWideGlyphs("SignedMH. alvorsn") })],
  });

  test("a double-click on bare paper opens a field at the press, in the nearest span's font, size and colour", async () => {
    const screen = await openEditor({ doc: RED_DOC });
    const pressed = await doubleClickPaper(screen, [300, 300]);

    const field = screen.getByRole("textbox", { name: "New text" });
    await expect.element(field).toHaveFocus();
    const shown = field.element().getBoundingClientRect();
    expect(Math.abs(shown.left - pressed.x)).toBeLessThan(1);
    expect(Math.abs((shown.top + shown.bottom) / 2 - pressed.y)).toBeLessThan(3);
    expect(getComputedStyle(field.element()).color).toBe("rgb(204, 0, 0)");
    const size = screen.getByText("20 pt");
    await expect.element(size).toBeVisible();
    expect(size.element().parentElement?.textContent).toBe("Times Roman20 ptlooks identical");
    const faces = screen.getByRole("listbox", { name: "Font" });
    await expect.element(faces.getByRole("option", { name: "Times Roman", selected: true })).toBeVisible();
    await expect.element(faces.getByRole("option", { name: "Caveat Bold" })).toBeVisible();
  });

  test("Enter adds one insert to the render's edits, in the nearest span's style", async () => {
    const screen = await openEditor({ doc: RED_DOC });
    await doubleClickPaper(screen, [300, 300]);
    await userEvent.keyboard("Signed");
    await userEvent.keyboard("{Enter}");

    await expect.poll(lastRendered).toHaveLength(1);
    const [inserted] = lastRendered();
    expect(inserted).toMatchObject({ kind: "insert", page: 0, text: "Signed", size: 20, font: "Times-Roman" });
    expect(inserted?.kind === "insert" && inserted.color).toEqual([0.8, 0, 0]);
    await expect.element(screen.getByRole("banner").getByText("1 change")).toBeVisible();
  });

  test("Escape with nothing typed adds none", async () => {
    const screen = await openEditor({ doc: RED_DOC });
    await doubleClickPaper(screen, [300, 300]);
    await expect.element(screen.getByRole("textbox", { name: "New text" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");

    await expect.element(screen.getByRole("textbox", { name: "New text" })).not.toBeInTheDocument();
    expect(renderStrips).not.toHaveBeenCalled();
  });

  test("on a touch screen its field is set at 16 px, so iOS doesn't zoom, and drawn as a mouse's is", async () => {
    const screen = await openEditor({ doc: RED_DOC });
    await doubleClickPaper(screen, [300, 300]);
    const field = screen.getByRole("textbox", { name: "New text" });
    await expect.element(field).toHaveFocus();
    const onPage = () => {
      const box = field.element().getBoundingClientRect();
      const sheet = field.element().closest("section")?.querySelector("img")?.getBoundingClientRect();
      return { top: box.top - (sheet?.top ?? 0), height: box.height };
    };
    const atDesk = { ...onPage(), fontPx: getComputedStyle(field.element()).fontSize };
    await userEvent.keyboard("{Escape}");
    await expect.element(field).not.toBeInTheDocument();

    await emulateTouchScreen();
    await doubleClickPaper(screen, [300, 300]);
    await expect.element(field).toHaveFocus();
    expect(getComputedStyle(field.element()).fontSize).toBe("16px");
    const scale = () => new DOMMatrix(getComputedStyle(field.element()).transform).a;
    await expect.poll(scale).toBeLessThan(1);
    expect(16 * scale()).toBeCloseTo(parseFloat(atDesk.fontPx), 1);
    expect(onPage().height).toBeCloseTo(atDesk.height, 0);
    expect(onPage().top).toBeCloseTo(atDesk.top, 0);
  });

  test("a double-click on a span still edits the span", async () => {
    const screen = await openEditor({ doc: RED_DOC });
    const mark = await drawnButton(screen);
    await mark.dblClick();

    await expect.element(screen.getByRole("textbox", { name: "Change “was here”" })).toHaveFocus();
    expect(screen.getByRole("textbox", { name: "New text" }).query()).toBeNull();
  });

  test('in a page font a similar one draws, "a similar font" shows in full as the field opens, heard once', async () => {
    const screen = await openEditor({ doc: ARIAL_DOC });
    await doubleClickPaper(screen, [300, 300]);

    await expect.element(screen.getByRole("textbox", { name: "New text" })).toHaveFocus();
    const warning = fill(SENTENCES.substitute, { font: "Liberation Sans Regular" });
    const slip = newTextSlip();
    await expect.element(slip.getByText(warning)).toBeVisible();
    await expect.element(slip.getByText("a similar font", { exact: true })).toBeVisible();
    const status = screen.getByRole("status");
    await expect.element(status).toHaveTextContent(warning);
    const heard = status.element().firstElementChild;
    await userEvent.keyboard("a");
    await expect.element(screen.getByRole("textbox", { name: "New text" })).toHaveValue("a");
    expect(status.element().firstElementChild).toBe(heard);
  });

  test("typing a second letter the font lacks does not read the similar-font warning out again", async () => {
    const screen = await openEditor({ doc: ARIAL_DOC });
    await typeInSpan(screen, "was hereY");
    const status = screen.getByRole("status");
    await expect
      .element(status)
      .toHaveTextContent(fill(SENTENCES.missing, { chars: "Y", font: "Liberation Sans Regular" }));
    const heard = status.element().firstElementChild;
    await screen.getByRole("textbox").fill("was hereYZ");
    await expect.element(screen.getByRole("textbox")).toHaveValue("was hereYZ");
    expect(status.element().firstElementChild).toBe(heard);
  });

  test("Cmd+Enter on a span opens new text on the line below it; arrows nudge it a point, Shift+arrows ten", async () => {
    const screen = await openEditor({ doc: RED_DOC });
    const mark = await drawnButton(screen);
    mark.element().focus();
    await userEvent.keyboard("{Control>}{Enter}{/Control}");

    const field = screen.getByRole("textbox", { name: "New text" });
    await expect.element(field).toHaveFocus();
    await userEvent.keyboard("Signed{Enter}");
    await expect.poll(lastRendered).toHaveLength(1);
    const [placed] = lastRendered();
    const [x = 0, y = 0] = placed?.kind === "insert" ? placed.origin : [];
    expect([x, y]).toEqual([red.bbox.x0, (red.origin[1] ?? 0) + red.size * LINE_BELOW_EM]);

    await expect.element(screen.getByRole("button", { name: "Signed" })).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    await expect.poll(() => lastRendered()[0]).toMatchObject({ origin: [x + 1, y] });
    await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");
    await expect.poll(() => lastRendered()[0]).toMatchObject({ origin: [x + 1, y + 10] });
    await expect.element(screen.getByRole("button", { name: "Signed" })).toHaveFocus();
  });

  test("pointed at, new text's note says what it is and how to move it, in the server's words", async () => {
    const screen = await openEditor({ doc: RED_DOC });
    await addSigned(screen);
    const note = screen.getByRole("tooltip");
    await expect.element(note).toHaveTextContent(`${SENTENCES.new_text}${SENTENCES.new_text_moves}`);
  });

  test("Escape closes new text's note keyboard focus showed, until focus leaves it (WCAG 1.4.13, Dismissible)", async () => {
    const screen = await openEditor({ doc: RED_DOC });
    const mark = await addSigned(screen);
    const note = screen.getByRole("tooltip");
    await expect.element(note).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(note).not.toBeInTheDocument();
    await expect.element(mark).toHaveFocus();
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}{Tab}");
    await expect.element(mark).toHaveFocus();
    await expect.element(note).toBeVisible();
  });

  test("new text's note stays while the pointer moves from its mark onto it, and closes once it leaves both (WCAG 1.4.13, Hoverable)", async () => {
    const screen = await openEditor({ doc: RED_DOC });
    const mark = await addSigned(screen);
    mark.element().blur();
    await mark.hover();
    const note = screen.getByRole("tooltip");
    await expect.element(note).toBeVisible();
    await animationsDone();
    await note.hover();
    const movedAt = performance.now();
    await expect
      .poll(() => performance.now() - movedAt, { timeout: NOTE_CLOSE_DELAY_MS * 4 })
      .toBeGreaterThan(NOTE_CLOSE_DELAY_MS * 2);
    await expect.element(note).toBeVisible();
    expect(note.element()).not.toHaveAttribute("data-exiting");

    await screen.getByRole("region", { name: "Page 1" }).hover({ position: { x: 4, y: 4 } });
    expect(note.element()).not.toHaveAttribute("data-exiting");
    await expect.element(note, { timeout: NOTE_CLOSE_DELAY_MS * 4 }).not.toBeInTheDocument();
  });

  test("on a touch screen, a tap on new text shows its note in a finger's words, and a second tap types in it", async () => {
    const screen = await openEditor({ doc: RED_DOC });
    const mark = await addSigned(screen);
    mark.element().blur();
    await emulateTouchScreen();
    const box = mark.element().getBoundingClientRect();
    const at = middleOf(box);

    await tapAt(at);
    const note = screen.getByRole("tooltip");
    await expect.element(note).toHaveTextContent(`${SENTENCES.new_text}${SENTENCES.new_text_moves_touch}`);
    expect(screen.getByRole("textbox", { name: "Change “Signed”" }).query()).toBeNull();
    await tapAt(at);
    await expect.element(screen.getByRole("textbox", { name: "Change “Signed”" })).toHaveFocus();
  });

  const CANCELS: [string, (mark: Element, at: PointerEventInit) => void][] = [
    ["the browser cancels", (mark, at) => mark.dispatchEvent(new PointerEvent("pointercancel", at))],
    ["whose mark loses the pointer", (mark, at) => mark.dispatchEvent(new PointerEvent("lostpointercapture", at))],
    ["the window's losing focus cuts short", () => window.dispatchEvent(new FocusEvent("blur"))],
  ];

  test.each(CANCELS)("a drag %s puts the text back, and the next click and drag work", async (_, cancel) => {
    const screen = await openEditor({ doc: RED_DOC });
    const mark = await addSigned(screen);
    await expect.poll(lastRendered).toHaveLength(1);
    const sentX = () => {
      const [sent] = lastRendered();
      return sent?.kind === "insert" ? sent.origin[0] : undefined;
    };
    const x = sentX() ?? 0;
    const rendered = vi.mocked(renderStrips).mock.calls.length;
    const from = mark.element().getBoundingClientRect();
    const pointer = { pointerId: 7, pointerType: "mouse", isPrimary: true, button: 0, bubbles: true };
    const at = (dx: number) => ({ ...pointer, clientX: from.left + 2 + dx, clientY: from.top + 2 + dx });
    mark.element().dispatchEvent(new PointerEvent("pointerdown", at(0)));
    mark.element().dispatchEvent(new PointerEvent("pointermove", at(40)));
    await expect.poll(() => mark.element().getBoundingClientRect().left).toBeGreaterThan(from.left + 20);

    cancel(mark.element(), at(40));
    await expect.poll(() => mark.element().getBoundingClientRect().left).toBe(from.left);
    expect(vi.mocked(renderStrips).mock.calls.length).toBe(rendered);
    await mark.click();
    await expect.element(screen.getByRole("textbox", { name: "Change “Signed”" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(mark).toHaveFocus();
    mark.element().dispatchEvent(new PointerEvent("pointerdown", at(0)));
    mark.element().dispatchEvent(new PointerEvent("pointermove", at(30)));
    mark.element().dispatchEvent(new PointerEvent("pointerup", at(30)));
    await expect.poll(sentX).toBeGreaterThan(x);
  });

  async function dragOntoTheLine(screen: RenderResult, pointerType: string) {
    await doubleClickPaper(screen, [80, 60]);
    await userEvent.keyboard("Signed M. Halvorsen{Enter}");
    await expect.poll(lastRendered).toHaveLength(1);
    const mark = await drawnButton(screen, "Signed M. Halvorsen");
    const from = mark.element().getBoundingClientRect();
    const line = screen.getByRole("button", { name: "was here" }).element().getBoundingClientRect();
    const pointer = { pointerId: 7, pointerType, isPrimary: true, button: 0, bubbles: true };
    const grab = { ...pointer, clientX: from.left + 4, clientY: (from.top + from.bottom) / 2 };
    const over = { ...grab, clientY: (line.top + line.bottom) / 2 };
    mark.element().dispatchEvent(new PointerEvent("pointerdown", grab));
    mark.element().dispatchEvent(new PointerEvent("pointermove", over));
    await expect.poll(() => mark.element().getBoundingClientRect().top).toBeGreaterThan(from.top + 20);
    const under = document.elementFromPoint(over.clientX, over.clientY);
    expect(under?.textContent).toBe("was here");
    return { mark, from, under, over };
  }

  test("new text let go over a line drawn on it moves, and a click next types into it", async () => {
    const screen = await openEditor({ doc: RED_DOC });
    const { mark, under, over } = await dragOntoTheLine(screen, "mouse");
    const sentY = () => {
      const [sent] = lastRendered();
      return sent?.kind === "insert" ? sent.origin[1] : undefined;
    };
    const y = sentY() ?? 0;
    under?.dispatchEvent(new PointerEvent("pointerup", over));
    await expect.poll(sentY).toBeGreaterThan(y + 20);

    await mark.click();
    await expect.element(screen.getByRole("textbox", { name: "Change “Signed M. Halvorsen”" })).toHaveFocus();
  });

  test("new text over a redaction shows through its box, as the download draws it; moved off, the box is the page's white again", async () => {
    const screen = await openEditor({ doc: RED_DOC });
    const mark = await drawnButton(screen);
    mark.element().focus();
    await userEvent.keyboard("{Control>}{Backspace}{/Control}");
    const redacted = screen.getByRole("button", { name: "was here (redacted)" });
    await expect.element(redacted).toHaveFocus();
    const blend = () => getComputedStyle(redacted.element()).mixBlendMode;
    expect(blend()).toBe("normal");

    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await userEvent.keyboard("Signed{Enter}");
    await expect.element(screen.getByRole("button", { name: "Signed" })).toHaveFocus();
    await userEvent.keyboard("{Shift>}{ArrowUp}{ArrowUp}{/Shift}");
    await expect.poll(blend).toBe("multiply");
    expect(getComputedStyle(redacted.element()).backgroundColor).toBe(colorOf("--sheet"));

    await userEvent.keyboard("{Shift>}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{/Shift}");
    await expect.poll(blend).toBe("normal");
  });

  test("Tab from the fonts goes on to the page's next line, and the typing is kept", async () => {
    const screen = await openEditor({ doc: RED_DOC });
    await doubleClickPaper(screen, [300, 60]);
    await userEvent.keyboard("Signed{Tab}");
    await expect.element(screen.getByRole("option", { name: "Times Roman" })).toHaveFocus();
    await userEvent.keyboard("{Tab}");
    await expect.element(screen.getByRole("button", { name: red.text, exact: true })).toHaveFocus();
    await expect.element(screen.getByRole("button", { name: "Signed", exact: true })).toBeInTheDocument();
  });
});

describe("new text on a page with no text", () => {
  test("Ctrl+Enter on its tick, or on its delete button, opens new text there and deletes nothing", async () => {
    const screen = await openEditor({ doc: { ...DOC, pages: [A4, A4] } });
    screen.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: "Page 2" }).element().focus();
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    const field = screen.getByRole("textbox", { name: "New text" });
    await expect.element(field).toHaveFocus();

    await userEvent.keyboard("{Escape}");
    await expect.element(screen.getByRole("button", { name: "Delete page 2", exact: true })).toHaveFocus();
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await expect.element(field).toHaveFocus();
    expect(screen.getByRole("main").getByText("is left out of the download").query()).toBeNull();
  });

  const BARE = aDoc({ spans: [], fonts: [] });
  const tickOne = (screen: RenderResult) =>
    screen.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: "Page 1" });

  test("on the only page, opened from its tick, new text gives focus back to the tick, put away or undone", async () => {
    const screen = await openEditor({ doc: BARE });
    const tick = tickOne(screen);
    await expect.element(tick).toBeInTheDocument();
    tick.element().focus();
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await expect.element(screen.getByRole("textbox", { name: "New text" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(tick).toHaveFocus();

    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await userEvent.keyboard("Signed{Enter}");
    await expect.element(screen.getByRole("button", { name: "Signed" })).toHaveFocus();
    await userEvent.keyboard("{Control>}z{/Control}");
    await expect.element(tick).toHaveFocus();
  });
});

describe("new text in a face we ship", () => {
  test("a signature whose face lacks a letter is in a similar font as it's typed, and the bar counts it so", async () => {
    const screen = await openEditor({ doc: DOC });
    await doubleClickPaper(screen, [300, 300]);
    await userEvent.keyboard("Ω Smith");
    await screen.getByRole("option", { name: "Caveat Bold" }).click();
    await expect.element(newTextSlip().getByText("Noto Sans Bold", { exact: false })).toBeVisible();
    await userEvent.keyboard("{Enter}");

    const count = screen.getByRole("button", { name: "1 change in a similar font" });
    await expect.element(count).toBeVisible();
    await count.click();
    const row = screen.getByRole("dialog").getByText("Caveat Bold", { exact: true });
    await expect.element(row).toBeVisible();
    await expect.element(screen.getByRole("dialog").getByText(/Noto Sans Bold/)).toBeVisible();
  });
});
