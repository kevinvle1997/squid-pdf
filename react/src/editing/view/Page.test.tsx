import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";
import { type RenderResult, render } from "vitest-browser-react";
import "@fontsource/figtree/600.css";
import "../../styles/tokens.css";
import "../../styles/base.css";
import { pageImage, renderStrips } from "../../api/client";
import type { Document, ImageInfo, PageInfo, Render } from "../../api/types";
import { animationsDone, colorOf, emulateTouchScreen, middleOf, tapAt } from "../../browserTesting";
import {
  A4,
  aBoldSentence,
  aDoc,
  aFit,
  aFont,
  aFontList,
  aRedact,
  aReply,
  aSpan,
  halfWideGlyphs,
  SENTENCES,
} from "../../fixtures";
import { aPageImage, typeAndKeep } from "../../testing";
import { NOTE_CLOSE_DELAY_MS } from "../constants";
import { createEditor, type Editor, undo } from "../editor";
import { openFind, typeQuery } from "../find";
import { askForNearImages } from "../images";
import { openNewTextAt } from "../newText";
import { redact } from "../redaction";
import { loadShippedFaces } from "../shippedFaces";
import { edit } from "../typing";
import { fill } from "../words";
import { EditorContext } from "./context";
import { onBarePaper } from "./keys";
import { Page } from "./Page";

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
  fontList: vi.fn(async () => aFontList()),
  putFont: vi.fn(() => new Promise<never>(() => undefined)),
}));

const drawn = vi.hoisted(() => ({ margins: 0, buttons: 0 }));
vi.mock(import("../../ui/Button"), async (original) => {
  const module = await original();
  return {
    ...module,
    Button: (props: Parameters<typeof module.Button>[0]) => {
      drawn.buttons++;
      return module.Button(props);
    },
  };
});
vi.mock(import("./Margin"), async (original) => {
  const module = await original();
  return {
    ...module,
    Margin: (props: Parameters<typeof module.Margin>[0]) => {
      drawn.margins++;
      return module.Margin(props);
    },
  };
});

const WORDS = "was here";
const span = aSpan({ id: "s1", text: WORDS, size: 20, bbox: { x0: 72, y0: 100, x1: 152, y1: 124 }, origin: [72, 120] });
const glyphs = halfWideGlyphs("abcdefghijklmnopqrstuvwxyz ");
const elsewhere = aSpan({ id: "s2", page: 1, text: "was there" });
const DOC = aDoc({ spans: [span, elsewhere], fonts: [aFont("Times-Roman", { glyphs })] });

const FILE = new File(["%PDF-"], "contract.pdf");
const VIEWPORT = { width: window.innerWidth, height: window.innerHeight };
const ROOM_UNDER_FOOT = { width: 1400, height: 1400 };

let editor: Editor;
let spacer: HTMLElement | null = null;

function openDocument(doc: Document) {
  editor = createEditor(FILE, doc, 2);
}

beforeEach(() => {
  vi.mocked(renderStrips)
    .mockReset()
    .mockReturnValue(new Promise<Render>(() => undefined));
  openDocument(DOC);
});

afterEach(async () => {
  spacer?.remove();
  spacer = null;
  await page.viewport(VIEWPORT.width, VIEWPORT.height);
});

async function draw(index = 0, info = A4, { scrolledIn = false } = {}) {
  const drawn = <Page index={index} info={info} shownNumber={index + 1} />;
  return render(
    <EditorContext.Provider value={editor}>
      {scrolledIn ? <div style={{ overflowX: "auto", paddingInline: 16 }}>{drawn}</div> : drawn}
    </EditorContext.Provider>,
  );
}

/** Its observers report a frame or more after layout, and a page coming near draws its marks in a transition. */
async function settled() {
  let count: number;
  do {
    count = drawn.margins;
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
  } while (drawn.margins !== count);
}

async function imageLoadedOn(screen: RenderResult, index = 0) {
  const region = screen.getByRole("region", { name: `Page ${index + 1}` });
  await expect.poll(() => region.element().querySelector("img")?.naturalWidth).toBeGreaterThan(0);
}

function contrastOnWhite(line: CSSStyleDeclaration): number {
  const [red = 0, green = 0, blue = 0] = (/rgb\((\d+), (\d+), (\d+)\)/.exec(line.backgroundImage) ?? [])
    .slice(1)
    .map(Number);
  const opacity = Number(line.opacity);
  const linear = (channel: number) => {
    const shown = (channel * opacity + 255 * (1 - opacity)) / 255;
    return shown <= 0.04045 ? shown / 12.92 : ((shown + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
  return 1.05 / (luminance + 0.05);
}

async function drawnMark(screen: RenderResult, words: string | RegExp = WORDS) {
  const mark = screen.getByRole("button", { name: words });
  await expect.element(mark).toBeInTheDocument();
  return mark;
}

/** Leaves the words selected: a caller's {ArrowRight} puts the caret after them, where a Mac's {End} may scroll. */
async function editSpan(screen: RenderResult, words = WORDS) {
  const mark = await drawnMark(screen, words);
  mark.element().focus();
  await userEvent.keyboard("{Enter}");
  return mark;
}

async function changeSpan(screen: RenderResult, text: string) {
  await editSpan(screen);
  await screen.getByRole("textbox").fill(text);
  await userEvent.keyboard("{Enter}");
}

async function pressBareSlip(within: Element, pointer: "mouse" | "finger") {
  const box = within.closest("[data-slip], [role=group]")?.getBoundingClientRect();
  if (box === undefined) throw new Error("no slip");
  await pressBy(pointer, { x: box.left + box.width / 2, y: box.top + 4 });
}

async function pressBarePaper(at: { x: number; y: number }, pointer: "mouse" | "finger") {
  const layer = document.querySelector("section img")?.parentElement;
  if (layer == null) throw new Error("the page's layer holds its image");
  expect(onBarePaper(document.elementFromPoint(at.x, at.y), layer)).toBe(true);
  await pressBy(pointer, at);
}

async function pressBy(pointer: "mouse" | "finger", at: { x: number; y: number }) {
  if (pointer === "finger") await tapAt(at);
  else await pressMouse(at);
}

/** A key pressed first, one React Aria counts as the keyboard's (Shift alone isn't) and nothing open hears. */
async function focusFromKeyboard(element: HTMLElement | SVGElement) {
  await userEvent.keyboard("{Escape}");
  element.focus();
}

async function moveMouse(from: { x: number; y: number }, to: { x: number; y: number }) {
  const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / 2));
  for (let step = 1; step <= steps; step++) {
    const along = step / steps;
    const at = { x: from.x + (to.x - from.x) * along, y: from.y + (to.y - from.y) * along };
    await cdp().send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
  }
}

async function pressMouse(at: { x: number; y: number }) {
  const press = { ...at, button: "left" as const, clickCount: 1 };
  await cdp().send("Input.dispatchMouseEvent", { type: "mousePressed", ...press });
  await cdp().send("Input.dispatchMouseEvent", { type: "mouseReleased", ...press });
}

const formFieldAt = (id: string, y0: number) =>
  aSpan({ id, text: `SSN ${id}`, form_field: true, bbox: { x0: 72, y0, x1: 152, y1: y0 + 24 } });
const FORM_FIELD = aSpan({ id: "s3", text: "SSN 078", form_field: true, bbox: { x0: 72, y0: 300, x1: 152, y1: 324 } });

async function drawFormField() {
  openDocument(aDoc({ spans: [FORM_FIELD], fonts: [aFont("Times-Roman")] }));
  const screen = await draw();
  return { screen, mark: await drawnMark(screen, "SSN 078") };
}

async function hoveredUnderALine() {
  openDocument(aDoc({ spans: [formFieldAt("above", 276), formFieldAt("below", 300)], fonts: [aFont("Times-Roman")] }));
  const screen = await draw();
  const above = screen.getByRole("button", { name: "SSN above" });
  const mark = await drawnMark(screen, "SSN below");
  const box = mark.element().getBoundingClientRect();
  const start = middleOf(box);
  await moveMouse(start, start);
  await expect.element(screen.getByRole("tooltip")).toBeVisible();
  await expect.element(mark).toHaveAttribute("aria-describedby");
  return { screen, above, mark, start };
}

async function slipSettled() {
  await document.fonts.ready;
  await animationsDone();
  await new Promise(requestAnimationFrame);
  await new Promise(requestAnimationFrame);
}

function farAway() {
  spacer = document.createElement("div");
  spacer.style.height = "20000px";
  document.body.append(spacer);
  window.scrollTo(0, 15000);
}

function sheetOf(element: Element): Element {
  const sheet = element.closest("section")?.querySelector(":scope > [style*='aspect-ratio']") ?? undefined;
  if (sheet === undefined) throw new Error("no sheet");
  return sheet;
}

describe("a page", () => {
  test("marks each span as a button named for its words", async () => {
    const screen = await draw();
    await expect.element(screen.getByRole("region", { name: "Page 1" })).toBeVisible();
    await drawnMark(screen);
  });

  test("Enter on a span opens a field in its place, and too long says by how much, in --warn", async () => {
    const screen = await draw();
    await editSpan(screen);
    const field = screen.getByRole("textbox", { name: `Change “${WORDS}”` });
    await expect.element(field).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    await userEvent.keyboard("xyz");
    const sentence = screen.getByText("about 38% too long for its place: shorten it, or it runs into what's beside it");
    await expect.element(sentence).toBeVisible();
    expect(getComputedStyle(sentence.element()).color).toBe(colorOf("--warn"));
  });

  test("the chip is paper in the dark theme too: the page's red on the sheet's white", async () => {
    document.documentElement.dataset.theme = "dark";
    try {
      const screen = await draw();
      await editSpan(screen);
      await userEvent.keyboard("{End}xyz");
      const sentence = screen.getByText(
        "about 38% too long for its place: shorten it, or it runs into what's beside it",
      );
      await expect.element(sentence).toBeVisible();
      expect(getComputedStyle(sentence.element()).color).toBe(colorOf("--mark-warn"));
      const chip = sentence.element().closest("div");
      if (chip === null) throw new Error("no chip");
      expect(getComputedStyle(chip).backgroundColor).toBe(colorOf("--sheet"));
    } finally {
      delete document.documentElement.dataset.theme;
    }
  });

  const letters = "abcdefghijklmnopqrst";
  const long = aSpan({ id: "long", text: letters, bbox: { x0: 72, y0: 100, x1: 172, y1: 112 }, origin: [72, 110] });

  test("a line a little past its room offers the ways out; one pressed is drawn in the field at once, focus staying", async () => {
    openDocument(aDoc({ spans: [long], fonts: [aFont("Times-Roman", { glyphs })] }));
    const screen = await draw();
    await editSpan(screen, letters);
    const field = screen.getByRole("textbox");
    await userEvent.keyboard("{ArrowRight}u");

    const ways = screen.getByRole("radiogroup", { name: "How it fits" });
    await expect.element(ways).toBeVisible();
    await expect.element(ways.getByRole("radio", { name: "Leave it long" })).toBeChecked();
    await expect
      .element(screen.getByText("about 5% too long for its place: shorten it, or it runs into what's beside it"))
      .toBeVisible();
    const fontSize = () => parseFloat(getComputedStyle(field.element()).fontSize);
    const asTyped = fontSize();

    await ways.getByRole("radio", { name: "Make it slightly smaller" }).click();
    await expect.element(field).toHaveFocus();
    expect(fontSize()).toBeCloseTo((asTyped * 100) / 105, 1);
    await expect
      .element(screen.getByText("about 5% too long for its place: shorten it, or it runs into what's beside it"))
      .not.toBeInTheDocument();

    await userEvent.keyboard("{ArrowDown}");
    await expect.element(ways.getByRole("radio", { name: "Tighten the letters" })).toBeChecked();
    expect(fontSize()).toBeCloseTo(asTyped, 1);
    expect(getComputedStyle(field.element()).transform).not.toBe("none");
    await expect.element(field).toHaveFocus();
  });

  test("the chip says the verdict on what's typed: it looks identical, or a similar font draws it, warned", async () => {
    const screen = await draw();
    await editSpan(screen);
    await expect.element(screen.getByText("looks identical")).toBeVisible();
    await userEvent.keyboard("{Escape}");

    const arial = aSpan({
      ...span,
      id: "s3",
      text: "in arial",
      font: "Arial",
      fidelity: "substitute",
      substitute: "Liberation Sans Regular",
      in_file: false,
    });
    openDocument(aDoc({ spans: [arial], fonts: [aFont("Arial", { substitute: "Liberation Sans Regular", glyphs })] }));
    screen.rerender(
      <EditorContext.Provider value={editor}>
        <Page index={0} info={A4} shownNumber={1} />
      </EditorContext.Provider>,
    );
    await editSpan(screen, "in arial");
    const similar = screen.getByText("a similar font", { exact: true });
    await expect.element(similar).toBeVisible();
    expect(getComputedStyle(similar.element()).color).toBe(colorOf("--warn"));
  });

  test("Enter keeps the edit and puts focus back on the span; its margin note puts it back, and focus with it", async () => {
    const screen = await draw();
    await changeSpan(screen, "is here");
    expect(vi.mocked(renderStrips)).toHaveBeenCalledTimes(1);
    await expect.element(screen.getByRole("button", { name: "is here" })).toHaveFocus();

    const note = screen.getByRole("button", { name: `Undo: “is here” goes back to “${WORDS}”` });
    await note.click();
    await expect.element(note).not.toBeInTheDocument();
    expect(editor.store.get().reading.spans.size).toBe(0);
    await expect.element(screen.getByRole("button", { name: WORDS })).toHaveFocus();
  });

  test.each(["mouse", "finger"] as const)(
    "a press by %s on the chip's bare background keeps the edit open, focus in the field",
    async (pointer) => {
      if (pointer === "finger") await emulateTouchScreen();
      const screen = await draw();
      await editSpan(screen);
      await userEvent.keyboard("{ArrowRight} now");
      const field = screen.getByRole("textbox");
      await pressBareSlip(screen.getByRole("button", { name: "Redact" }).element(), pointer);
      await expect.element(field).toHaveFocus();
      await expect.element(field).toHaveValue(`${WORDS} now`);
    },
  );

  test.each(["mouse", "finger"] as const)(
    "a press by %s on bare paper while typing keeps the edit, focus on the span, and the page stays where it is",
    async (pointer) => {
      if (pointer === "finger") await emulateTouchScreen();
      await page.viewport(1400, 400);
      const screen = await draw();
      await editSpan(screen);
      await userEvent.keyboard("{ArrowRight} now");
      await slipSettled();
      const field = screen.getByRole("textbox").element();
      window.scrollBy(0, field.getBoundingClientRect().bottom + 40);
      const scrolled = window.scrollY;
      const sheet = sheetOf(field).getBoundingClientRect();
      await pressBarePaper({ x: sheet.left + sheet.width / 2, y: 200 }, pointer);
      await expect.element(screen.getByRole("button", { name: `${WORDS} now` })).toHaveFocus();
      expect(window.scrollY).toBe(scrolled);
    },
  );

  test("Redact in the field's chip takes the whole span out, typed words and all, and its margin note puts it back", async () => {
    await page.viewport(1400, 900);
    const screen = await draw();
    await editSpan(screen);
    await userEvent.keyboard("{ArrowRight} now");
    await screen.getByRole("button", { name: "Redact" }).click();
    await expect.element(screen.getByRole("textbox")).not.toBeInTheDocument();
    expect(editor.store.get().reading.edits).toEqual([aRedact(span.id)]);

    const note = screen.getByRole("button", { name: `Undo: “${WORDS}” is no longer redacted` });
    await expect.element(note).toBeVisible();
    expect(note.element().textContent).toBe(WORDS);
    await note.click();
    await expect.element(note).not.toBeInTheDocument();
    expect(editor.store.get().reading.edits).toEqual([]);
  });

  test("the field stays while the page it's on is scrolled far away", async () => {
    const screen = await draw();
    await editSpan(screen);
    const field = screen.getByRole("textbox");
    await expect.element(field).toBeInTheDocument();
    farAway();
    const sheet = screen.getByRole("region", { name: "Page 1" }).element();
    await vi.waitFor(() => expect(sheet.querySelector("img")).toBeNull());
    await expect.element(field).toBeInTheDocument();
  });

  test("a page scrolled far away holds none of its changes' notes or previews, and has them again as it comes back", async () => {
    const screen = await draw();
    await changeSpan(screen, "is here");
    const note = screen.getByRole("button", { name: /^Undo: / });
    const sheet = screen.getByRole("region", { name: "Page 1" }).element();
    await expect.element(note).toBeVisible();
    await vi.waitFor(() => expect(sheet.querySelector("[data-preview]")).not.toBeNull());
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    farAway();
    await expect.element(note).not.toBeInTheDocument();
    expect(sheet.querySelector("[data-preview]")).toBeNull();
    window.scrollTo(0, 0);
    await expect.element(note).toBeVisible();
    await vi.waitFor(() => expect(sheet.querySelector("[data-preview]")).not.toBeNull());
  });

  test("a page that left and came back between two readings of where it is, is the page in view, its marks drawn", async () => {
    const watchers: { say: IntersectionObserverCallback; heard: IntersectionObserverEntry[]; watcher: Watcher }[] = [];
    class Watcher extends IntersectionObserver {
      constructor(say: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        const heard: IntersectionObserverEntry[] = [];
        super((entries) => heard.push(...entries), options);
        watchers.push({ say, heard, watcher: this });
      }
    }
    vi.stubGlobal("IntersectionObserver", Watcher);
    try {
      const screen = await draw(1);
      const allHeard = (there: boolean) => () => {
        for (const { heard } of watchers) expect(heard.map((entry) => entry.isIntersecting)).toContain(there);
      };
      await vi.waitFor(allHeard(true));
      farAway();
      await vi.waitFor(allHeard(false));
      expect(screen.getByRole("button", { name: "was there" }).query()).toBeNull();
      for (const { say, heard, watcher } of watchers) {
        const [left, back] = [false, true].map((there) => heard.find((entry) => entry.isIntersecting === there));
        if (left === undefined || back === undefined) throw new Error("heard both");
        say([left, back], watcher);
      }
      expect(editor.store.get().pageInView).toBe(1);
      await expect.element(screen.getByRole("button", { name: "was there" })).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("on a touch screen the field is set at 16 px, so iOS doesn't zoom, and drawn at the span's size", async () => {
    await emulateTouchScreen();
    const screen = await draw();
    await editSpan(screen);
    const field = screen.getByRole("textbox").element();
    expect(getComputedStyle(field).fontSize).toBe("16px");
    const layer = field.closest("section")?.querySelector("img")?.getBoundingClientRect();
    if (layer === undefined) throw new Error("no page image");
    const spanPx = (pt: number) => (pt / A4.width) * layer.width;
    const drawn = field.getBoundingClientRect();
    expect(drawn.height).toBeCloseTo(spanPx(span.bbox.y1 - span.bbox.y0), 0);
    expect(drawn.left).toBeCloseTo(layer.left + spanPx(span.bbox.x0), 0);
    const scale = () => new DOMMatrix(getComputedStyle(field).transform).a;
    // Set once the field has measured its page, a frame or more after it opens.
    await expect.poll(() => 16 * scale()).toBeCloseTo(spanPx(span.size), 1);
  });

  test("on a touch screen, a tap on a line with nothing to say edits it, the word under it selected", async () => {
    await emulateTouchScreen();
    const screen = await draw();
    const mark = await drawnMark(screen);
    const box = mark.element().getBoundingClientRect();
    const at = { x: box.left + box.width / 4, y: box.top + box.height / 2 };
    await tapAt(at);
    const field = screen.getByRole("textbox");
    await expect.element(field).toHaveFocus();
    const input = field.element();
    if (!(input instanceof HTMLInputElement)) throw new Error("no field");
    expect(input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0)).toBe("was");
  });

  test("a redaction is the page's white where its words were, boxed in the pencil, not the wash a pointer draws", async () => {
    const screen = await draw();
    await editSpan(screen);
    await screen.getByRole("button", { name: "Redact" }).click();
    const mark = screen.getByRole("button", { name: `${WORDS} (redacted)` });
    await expect.element(mark).toBeInTheDocument();
    const style = getComputedStyle(mark.element());
    expect(style.backgroundColor).toBe(colorOf("--sheet"));
    expect(style.boxShadow).toContain(colorOf("--mark-change"));
  });

  test("typing redraws the field alone: the page it's on isn't drawn again, nor its chip's buttons", async () => {
    const screen = await draw();
    await editSpan(screen);
    const field = screen.getByRole("textbox", { name: `Change “${WORDS}”` });
    await expect.element(field).toHaveFocus();
    await imageLoadedOn(screen);
    await settled();
    const before = { ...drawn };
    await userEvent.keyboard("{ArrowRight}abc");
    await expect.element(field).toHaveValue(`${WORDS}abc`);
    expect(drawn).toEqual(before);
  });

  test("the server's render of one page doesn't draw another again", async () => {
    let land: (reply: Render) => void = () => undefined;
    vi.mocked(renderStrips).mockReturnValue(new Promise<Render>((resolve) => (land = resolve)));
    const screen = await draw(1);
    await drawnMark(screen, "was there");
    typeAndKeep(editor, span.id, "is here");
    await imageLoadedOn(screen, 1);
    await settled();
    const before = drawn.margins;
    land(aReply({ fits: { [span.id]: aFit() } }));
    await expect.poll(() => editor.store.get().drawn.from.has(0)).toBe(true);
    expect(drawn.margins).toBe(before);
  });

  test("a render that says other than its preview settles over its span; one that agrees swaps in silently", async () => {
    let land: (reply: Render) => void = () => undefined;
    vi.mocked(renderStrips).mockImplementation(() => new Promise<Render>((resolve) => (land = resolve)));
    const screen = await draw();
    await drawnMark(screen);
    const settles = () => screen.container.querySelectorAll<HTMLElement>("[data-settle]");
    typeAndKeep(editor, span.id, "is here");
    land(aReply({ fits: { [span.id]: aFit({ delta_pt: -10, missing: ["h"] }) } }));
    await expect.poll(() => settles().length).toBe(1);
    expect(getComputedStyle(settles()[0] as HTMLElement).animationDuration).toBe("0.4s");

    typeAndKeep(editor, span.id, "as here");
    land(aReply({ fits: { [span.id]: aFit({ delta_pt: -5 }) } }));
    await expect.poll(() => editor.store.get().drawn.fits.get(0)?.[span.id]?.delta_pt).toBe(-5);
    expect(settles()).toHaveLength(0);
  });

  test("an edit the server drew other than typed keeps the change's solid line, with a warning's dashed one under it", async () => {
    const message = "no h in this font, so the line is drawn in Liberation Serif Regular";
    vi.mocked(renderStrips).mockResolvedValue(aReply({ fits: { [span.id]: aFit({ missing: ["h"], message }) } }));
    const screen = await draw();
    await drawnMark(screen);
    typeAndKeep(editor, span.id, "is here");
    const mark = screen.getByRole("button", { name: "is here" });
    await expect.poll(() => editor.store.get().drawn.fits.get(0)?.[span.id]?.missing).toEqual(["h"]);
    const changed = getComputedStyle(mark.element(), "::after");
    expect(changed.backgroundImage).toBe("none");
    expect(changed.height).toBe("2px");
    const warned = getComputedStyle(mark.element(), "::before");
    expect(warned.backgroundImage).toContain("repeating-linear-gradient");
    expect(warned.height).toBe("2px");
  });

  test("find tints only the words it found, not their whole line", async () => {
    const screen = await draw();
    await drawnMark(screen);
    openFind(editor);
    typeQuery(editor, "here");
    const found = () => screen.container.querySelector<HTMLElement>("[data-found]");
    await expect.poll(() => found()).not.toBeNull();
    expect(parseFloat(found()?.style.left ?? "")).toBeCloseTo((112 / A4.width) * 100, 3);
    expect(parseFloat(found()?.style.width ?? "")).toBeCloseTo((40 / A4.width) * 100, 3);
  });

  describe("undo, before the server's render lands", () => {
    const below = aSpan({ id: "below", text: WORDS, size: 20, bbox: { x0: 72, y0: 300, x1: 152, y1: 324 } });
    const beside = aSpan({ id: "beside", text: WORDS, size: 20, bbox: { x0: 300, y0: 100, x1: 380, y1: 124 } });
    const strip = (y: number): ImageInfo => ({ page: 0, y, image: "" });

    async function bothChanged(other: typeof below, images: ImageInfo[]) {
      openDocument(aDoc({ spans: [span, other], fonts: DOC.fonts }));
      vi.mocked(renderStrips).mockResolvedValue(aReply({ images }));
      const screen = await draw();
      await expect.element(screen.getByRole("button", { name: WORDS }).first()).toBeInTheDocument();
      for (const id of [span.id, other.id]) {
        typeAndKeep(editor, id, "is here");
      }
      await expect.poll(() => screen.container.querySelectorAll("img[data-strip]").length).toBe(images.length);
      vi.mocked(renderStrips).mockReturnValue(new Promise<Render>(() => undefined));
      return screen;
    }

    test("puts the page's own pixels over a span put back on a line still changed, never its words in another face", async () => {
      const screen = await bothChanged(beside, [strip(98)]);
      undo(editor);
      await expect.poll(() => screen.container.querySelector("[data-original]")).not.toBeNull();
      expect(screen.container.querySelectorAll("img[data-strip]")).toHaveLength(1);
      expect(screen.container.querySelector("[data-preview]")).toBeNull();
    });
  });

  describe("the page's edge", () => {
    const pressedAt = (box: DOMRect) => {
      const { x, y } = middleOf(box);
      return document.elementFromPoint(x, y);
    };

    test("clips what's drawn past its foot: a mark there can't be pressed under the page", async () => {
      const past = aSpan({ id: "past", text: "under it", bbox: { x0: 72, y0: 846, x1: 152, y1: 858 } });
      openDocument(aDoc({ spans: [span, past], fonts: DOC.fonts }));
      const screen = await draw();
      const mark = await drawnMark(screen, "under it");
      expect(mark.element().contains(pressedAt(mark.element().getBoundingClientRect()))).toBe(false);
    });

    test("lets the slip of a line at its foot hang past it, whole, and pressed", async () => {
      await page.viewport(ROOM_UNDER_FOOT.width, ROOM_UNDER_FOOT.height);
      const foot = aSpan({ ...span, id: "foot", text: "at the foot", bbox: { x0: 72, y0: 820, x1: 152, y1: 834 } });
      openDocument(aDoc({ spans: [foot], fonts: DOC.fonts }));
      const screen = await draw();
      await editSpan(screen, "at the foot");
      const redact = screen.getByRole("button", { name: "Redact" });
      await expect.element(redact).toBeVisible();
      redact.element().scrollIntoView({ block: "center" });
      const sheet = sheetOf(screen.getByRole("textbox").element()).getBoundingClientRect();
      const box = redact.element().getBoundingClientRect();
      expect(box.top).toBeGreaterThan(sheet.bottom);
      expect(redact.element().contains(pressedAt(box))).toBe(true);
    });

    test("keeps the slip upright on a turned page, on the side under its line, level with where the line starts", async () => {
      await page.viewport(1400, 900);
      const screen = await draw(0, { ...A4, turn_cw: 90 });
      await editSpan(screen);
      const redact = screen.getByRole("button", { name: "Redact" });
      await expect.element(redact).toBeVisible();
      await animationsDone();
      const button = redact.element().getBoundingClientRect();
      expect(button.width).toBeGreaterThan(button.height);
      const field = screen.getByRole("textbox").element().getBoundingClientRect();
      const slip = redact.element().closest("[data-slip]")?.getBoundingClientRect();
      if (slip === undefined) throw new Error("no slip");
      expect(slip.right).toBeLessThanOrEqual(field.left + 1);
      const sheet = sheetOf(screen.getByRole("textbox").element()).getBoundingClientRect();
      expect(slip.top).toBeCloseTo(sheet.top + (span.bbox.x0 / A4.width) * sheet.height, 0);
    });

    async function openNewText(info: PageInfo, at: [number, number], { doc = DOC, words = "" } = {}) {
      openDocument(doc);
      await loadShippedFaces(editor);
      const screen = await draw(0, info);
      openNewTextAt(editor, 0, at);
      const field = screen.getByRole("textbox", { name: "New text" });
      await expect.element(field).toHaveFocus();
      if (words !== "") await userEvent.keyboard(words);
      const faces = screen.getByRole("listbox", { name: "Font" });
      await expect.element(faces).toBeVisible();
      await animationsDone();
      const slip = () => faces.element().closest("[data-slip]")?.getBoundingClientRect() ?? new DOMRect();
      return { screen, field, faces, slip };
    }

    test("Tab in new text's field goes on to its fonts, and Shift+Tab back, the typing still open", async () => {
      const { field, faces } = await openNewText(A4, [300, 60], { words: "Signed" });
      await userEvent.keyboard("{Tab}");
      await expect.element(faces.getByRole("option", { name: "Times Roman" })).toHaveFocus();
      await userEvent.keyboard("{ArrowDown}");
      await expect.element(faces.getByRole("option", { name: "Caveat", exact: true, selected: true })).toHaveFocus();
      await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
      await expect.element(field).toHaveFocus();
      await expect.element(field).toHaveValue("Signed");
    });
  });

  test("on a wide screen, a margin note shows only the words the edit changed, and its name the whole line", async () => {
    await page.viewport(1400, 900);
    const screen = await draw();
    await changeSpan(screen, "is here");
    const note = screen.getByRole("button", { name: `Undo: “is here” goes back to “${WORDS}”` });
    await expect.element(note).toBeVisible();
    expect(note.element().textContent).toBe("was");
  });

  test("on a narrow screen, each change is a line under the page that says it's pressed to undo", async () => {
    await page.viewport(400, 900);
    const screen = await draw();
    await changeSpan(screen, "is here");
    const line = screen.getByRole("button", { name: `Undo: “is here” goes back to “${WORDS}”` });
    await expect.element(line).toBeVisible();
    expect(line.element().textContent).toBe(`${WORDS}is hereUndo`);
  });

  test("a span with a note shares the page's note: keyboard focus shows it, Escape closes it, Enter still edits", async () => {
    const { screen, mark } = await drawFormField();
    await focusFromKeyboard(mark.element());
    const note = screen.getByText(SENTENCES.form_field_not_edited, { exact: false });
    await expect.element(note).toBeVisible();
    await expect.element(mark).toHaveAccessibleDescription(SENTENCES.form_field_not_edited);

    await userEvent.keyboard("{Escape}");
    await expect.element(note).not.toBeInTheDocument();
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByRole("textbox", { name: "Change “SSN 078”" })).toHaveFocus();
  });

  test("text a form field draws has the dashed warning line, and its note says an edit is left out", async () => {
    const { screen, mark } = await drawFormField();
    const line = getComputedStyle(mark.element(), "::after");
    expect(line.backgroundImage).toContain("repeating-linear-gradient");
    expect(contrastOnWhite(line)).toBeGreaterThanOrEqual(3);
    await mark.hover();
    await expect.element(screen.getByText(SENTENCES.form_field_not_edited)).toBeVisible();
  });

  test("text an edit won't match has no line at rest; editing it says why, warned, and the chip that it will look different", async () => {
    const turned = aSpan({
      id: "s4",
      text: "turned",
      fidelity: "approximate",
      why: { code: "turned_text", params: {} },
      bbox: { x0: 72, y0: 300, x1: 152, y1: 324 },
    });
    openDocument(aDoc({ spans: [turned], fonts: [aFont("Times-Roman", { glyphs })] }));
    const screen = await draw();
    const mark = await drawnMark(screen, "turned");
    expect(getComputedStyle(mark.element(), "::after").backgroundImage).toBe("none");
    mark.element().focus();
    await userEvent.keyboard("{Enter}");
    const note = screen.getByText(SENTENCES.approximate.turned_text ?? "");
    await expect.element(note).toBeVisible();
    await expect.element(screen.getByText("will look different", { exact: true })).toBeVisible();
    expect(getComputedStyle(note.element()).color).toBe(colorOf("--warn"));
  });

  test("hover shows a span's note and a click's focus alone doesn't; a click edits, its caret where it pressed", async () => {
    openDocument(aDoc({ spans: [FORM_FIELD], fonts: [aFont("Times-Roman", { glyphs: halfWideGlyphs("SSN 078") })] }));
    const screen = await draw();
    const mark = await drawnMark(screen, "SSN 078");
    const note = screen.getByText(SENTENCES.form_field_not_edited);
    await userEvent.click(screen.getByRole("region", { name: "Page 1" }), { position: { x: 1, y: 1 } });
    mark.element().focus();
    await expect.element(mark).toHaveAttribute("aria-describedby");
    await expect.element(note).not.toBeInTheDocument();
    await mark.hover();
    await expect.element(note).toBeVisible();

    await mark.click({ position: { x: 1, y: 4 } });
    const textbox = screen.getByRole("textbox");
    await expect.element(textbox).toHaveFocus();
    const input = textbox.element() as HTMLInputElement;
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 0]);
  });

  test.each([90, 180, 270] as const)(
    "on a page turned %i degrees, a click at the far end of the line puts the caret at the line's end",
    async (turnCw) => {
      openDocument(aDoc({ spans: [FORM_FIELD], fonts: [aFont("Times-Roman", { glyphs: halfWideGlyphs("SSN 078") })] }));
      const screen = await draw(0, { ...A4, turn_cw: turnCw });
      const mark = await drawnMark(screen, "SSN 078");
      const { width, height } = mark.element().getBoundingClientRect();
      const end = { 90: { x: 2, y: height - 2 }, 180: { x: 2, y: 2 }, 270: { x: 2, y: 2 } }[turnCw];
      await mark.click({ position: { x: Math.min(end.x, width - 1), y: end.y } });
      const input = screen.getByRole("textbox").element() as HTMLInputElement;
      expect(input.selectionStart).toBe("SSN 078".length);
    },
  );

  test("a span's note stays while the pointer moves from its mark onto it, over the line above, and closes once it leaves both", async () => {
    const { screen, above, mark, start } = await hoveredUnderALine();
    const note = screen.getByRole("tooltip");
    const noteBox = note.element().getBoundingClientRect();
    const onNote = { x: start.x, y: noteBox.top + noteBox.height / 2 };
    await moveMouse(start, onNote);
    const movedAt = performance.now();
    await expect
      .poll(() => performance.now() - movedAt, { timeout: NOTE_CLOSE_DELAY_MS * 4 })
      .toBeGreaterThan(NOTE_CLOSE_DELAY_MS * 2);
    await expect.element(note).toBeVisible();
    expect(note.element()).not.toHaveAttribute("data-exiting");
    await expect.element(mark).toHaveAttribute("aria-describedby");
    await expect.element(above).not.toHaveAttribute("aria-describedby");

    await moveMouse(onNote, { x: 1, y: noteBox.top - 40 });
    await expect.element(note, { timeout: NOTE_CLOSE_DELAY_MS * 4 }).not.toBeInTheDocument();
  });

  test("Escape closes a span's note a hover showed, with nothing focused (WCAG 1.4.13, Dismissible)", async () => {
    const { screen } = await hoveredUnderALine();
    expect(document.activeElement).toBe(document.body);
    await userEvent.keyboard("{Escape}");
    await expect.element(screen.getByRole("tooltip")).not.toBeInTheDocument();
  });

  test("a span's note keyboard focus showed stays as the pointer passes over it and leaves (WCAG 1.4.13, Persistent)", async () => {
    const { screen, mark } = await drawFormField();
    await focusFromKeyboard(mark.element());
    const note = screen.getByRole("tooltip");
    await expect.element(note).toBeVisible();
    await animationsDone();
    const noteBox = note.element().getBoundingClientRect();
    const onNote = middleOf(noteBox);
    await moveMouse(onNote, onNote);
    await moveMouse(onNote, { x: 1, y: noteBox.top - 40 });
    const leftAt = performance.now();
    await expect
      .poll(() => performance.now() - leftAt, { timeout: NOTE_CLOSE_DELAY_MS * 4 })
      .toBeGreaterThan(NOTE_CLOSE_DELAY_MS * 2);
    await expect.element(mark).toHaveFocus();
    await expect.element(note).toBeVisible();
    expect(note.element()).not.toHaveAttribute("data-exiting");
    await expect.element(mark).toHaveAttribute("aria-describedby");
  });
});

describe("a page of pictures", () => {
  const PHOTOS: PageInfo = { ...A4, quick_image: true };
  const isExact = (image: HTMLImageElement) =>
    image.src.startsWith("blob:") && image.dataset.quick === undefined && image.dataset.strip === undefined;

  /** The exact image lands once decoded: held until the returned function lets it. Strips decode as ever. */
  function holdDecoding(): () => void {
    let decoded: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      decoded = resolve;
    });
    const decode = HTMLImageElement.prototype.decode;
    const spy = vi.spyOn(HTMLImageElement.prototype, "decode").mockImplementation(function (this: HTMLImageElement) {
      return isExact(this) ? held : decode.call(this);
    });
    return () => {
      decoded();
      spy.mockRestore();
    };
  }

  function photoPage() {
    openDocument(aDoc({ ...DOC, pages: [PHOTOS, A4] }));
    return draw(0, PHOTOS);
  }

  const quickImageIn = (screen: RenderResult) => screen.container.querySelector("img[data-quick]");

  test("shows its quick image under the exact one until that one is decoded, then the exact one alone", async () => {
    const decoded = holdDecoding();
    const screen = await photoPage();
    await imageLoadedOn(screen);
    const [under, over] = screen.container.querySelectorAll("section img");
    expect(under).toBe(quickImageIn(screen));
    expect(over).not.toHaveAttribute("data-quick");
    decoded();
    await expect.poll(() => quickImageIn(screen)).toBeNull();
    expect(screen.container.querySelectorAll("section img")).toHaveLength(1);
  });

  test("shows no quick image again once its exact one has landed, as a zoom asks for a sharper one", async () => {
    const screen = await photoPage();
    const exact = () => screen.container.querySelector<HTMLImageElement>("section img:not([data-quick])");
    await expect.poll(() => exact()?.naturalWidth).toBeGreaterThan(0);
    await expect.poll(() => quickImageIn(screen)).toBeNull();
    const shown = exact()?.src;
    vi.mocked(pageImage).mockClear();
    editor.store.set({ scale: 3 });
    askForNearImages(editor);
    await expect.poll(() => exact()?.src).not.toBe(shown);
    const asked = vi.mocked(pageImage).mock.calls.map(([address]) => new URL(address, location.href).pathname);
    expect(asked.filter((path) => path.endsWith("/quick"))).toEqual([]);
    expect(quickImageIn(screen)).toBeNull();
  });

  test("drops its quick image for an edit, so strips land over the exact image, never the quick one", async () => {
    const decoded = holdDecoding();
    vi.mocked(renderStrips).mockResolvedValue(aReply({ images: [{ page: 0, y: 98, image: "" }] }));
    const screen = await photoPage();
    await drawnMark(screen);
    expect(quickImageIn(screen)).not.toBeNull();
    typeAndKeep(editor, span.id, "is here");
    await expect.poll(() => screen.container.querySelectorAll("img[data-strip]").length).toBe(1);
    expect(quickImageIn(screen)).toBeNull();
    decoded();
  });
});

describe("a line of several runs", () => {
  const SENTENCE = "Text is grouped into spans (one style)";

  beforeEach(() => {
    openDocument(aDoc(aBoldSentence()));
  });

  async function editLine() {
    const screen = await draw();
    await editSpan(screen, SENTENCE);
    const field = screen.getByRole("textbox", { name: `Change “${SENTENCE}”` });
    await expect.element(field).toHaveFocus();
    return { screen, field };
  }

  function runsOf(field: Element): string[] {
    return [...field.querySelectorAll("[data-run]")].map((run) => run.textContent ?? "");
  }

  test("words typed at the end of the bold run go into it, and those after it stay their own", async () => {
    const { field } = await editLine();
    await userEvent.keyboard("{ArrowRight}");
    for (let step = 0; step < " (one style)".length; step++) await userEvent.keyboard("{ArrowLeft}");
    await userEvent.keyboard("!");
    expect(runsOf(field.element())).toEqual(["Text is grouped into ", "spans!", " (one style)"]);
    expect(editor.store.get().draft).toMatchObject({ runs: ["Text is grouped into ", "spans!", " (one style)"] });
  });

  test("kept, its runs after the change preview moved along, one margin note, and its press puts the line back", async () => {
    await page.viewport(1400, 900);
    const { screen } = await editLine();
    await userEvent.keyboard("{ArrowRight}");
    for (let step = 0; step < " (one style)".length; step++) await userEvent.keyboard("{ArrowLeft}");
    await userEvent.keyboard("xx{Enter}");
    await expect
      .element(screen.getByRole("button", { name: "Text is grouped into spansxx (one style)" }))
      .toHaveFocus();
    const previews = () => [...document.querySelectorAll<HTMLElement>("[data-preview]")];
    await expect.poll(() => previews().map((each) => each.textContent)).toEqual(["spansxx", " (one style)"]);
    const layer = previews()[1]?.offsetParent;
    const leftPt = ((previews()[1]?.offsetLeft ?? 0) / (layer?.clientWidth ?? 1)) * A4.width;
    expect(leftPt).toBeCloseTo(212, 0);
    const note = await drawnMark(screen, /^Undo: “Text is grouped into spansxx/);
    expect(screen.getByRole("button", { name: /^Undo:/ }).elements()).toHaveLength(1);
    await userEvent.click(note);
    await expect.element(screen.getByRole("button", { name: SENTENCE })).toHaveFocus();
    expect(editor.store.get().reading.edits).toEqual([]);
  });

  test("Cmd+Z in the field undoes its typing a word at a time, and Cmd+Shift+Z redoes it, the history untouched", async () => {
    const { field } = await editLine();
    await userEvent.keyboard("{ArrowRight} two");
    const lastRun = () => runsOf(field.element())[2];
    await expect.poll(lastRun).toBe(" (one style) two");
    await userEvent.keyboard("{Control>}z{/Control}");
    await expect.poll(lastRun).toBe(" (one style) ");
    await userEvent.keyboard("{Control>}z{/Control}");
    await expect.poll(lastRun).toBe(" (one style)");
    await userEvent.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
    await expect.poll(lastRun).toBe(" (one style) ");
    await userEvent.keyboard("!");
    await expect.poll(lastRun).toBe(" (one style) !");
    expect(editor.store.get().history.done).toEqual([]);
  });

  test("a run redacted whole on a line that keeps its other words is boxed where it was, and the line says so", async () => {
    const screen = await draw();
    await drawnMark(screen, SENTENCE);
    edit(editor, "before", null);
    redact(editor, null, { selected: [SENTENCE.indexOf("spans"), SENTENCE.indexOf(" (one")] });
    const said = fill(SENTENCES.redacted, { text: "spans" });
    await expect.element(screen.getByRole("button", { name: `${SENTENCE} ${said}`, exact: true })).toBeInTheDocument();
    const boxes = [...screen.container.querySelectorAll<HTMLElement>("span[aria-hidden]")].filter((each) =>
      getComputedStyle(each).boxShadow.includes(colorOf("--mark-change")),
    );
    expect(boxes).toHaveLength(1);
    expect(parseFloat(boxes[0]?.style.left ?? "")).toBeCloseTo((177 / A4.width) * 100, 3);
    expect(parseFloat(boxes[0]?.style.width ?? "")).toBeCloseTo((25 / A4.width) * 100, 3);
  });

  async function compose(words: string) {
    const part = words.slice(0, 2);
    await cdp().send("Input.imeSetComposition", { text: part, selectionStart: 2, selectionEnd: 2 });
    await cdp().send("Input.insertText", { text: words });
  }

  test("an input method typing over every word, as the field opens from the keyboard, replaces them", async () => {
    const { screen } = await editLine();
    await compose("runs");
    // Chromium took the runs' elements out: the field is drawn afresh, the caret after the words.
    const field = screen.getByRole("textbox", { name: `Change “${SENTENCE}”` });
    await expect.element(field).toHaveFocus();
    await userEvent.keyboard("!");
    await expect.poll(() => runsOf(field.element())).toEqual(["runs!", "", ""]);
    expect(field.element().textContent).toBe("runs!");
    expect(editor.store.get().draft).toMatchObject({ runs: ["runs!", "", ""] });
    await userEvent.keyboard("{Control>}z{/Control}{Control>}z{/Control}");
    await expect.poll(() => field.element().textContent).toBe(SENTENCE);
  });

  /** The caret `steps` letters into the line's words, from their start. */
  async function caretAt(steps: number) {
    await userEvent.keyboard(`{ArrowLeft}${"{ArrowRight}".repeat(steps)}`);
  }

  test("Shift+Enter ends the field at the caret, typing goes in there, and what's kept leaves a mark each side", async () => {
    const { screen, field } = await editLine();
    await caretAt("Text is ".length);
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    const split = screen.getByRole("textbox", { name: "Change “Text is ”" });
    await expect.element(split).toHaveFocus();
    expect(runsOf(split.element())).toEqual(["Text is "]);
    // The caret still at the split, at the field's end.
    await userEvent.keyboard("a ");
    expect(runsOf(split.element())).toEqual(["Text is a "]);
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByRole("button", { name: /^grouped into spans/ })).toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: /^Text is a/ })).toHaveFocus();
    expect(field.query()).toBeNull();
  });

  test("Shift+Enter again at the split joins the two, in the one field, its caret where it was", async () => {
    const { field } = await editLine();
    await caretAt("Text is ".length);
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}{Shift>}{Enter}{/Shift}");
    await expect.element(field).toHaveFocus();
    await userEvent.keyboard("all ");
    expect(runsOf(field.element())).toEqual(["Text is all grouped into ", "spans", " (one style)"]);
  });

  test("Alt+Down opens the editor of the amount in the caret's run, and Escape puts focus back in the field", async () => {
    const amounts = aBoldSentence();
    const [first, bold, after] = amounts.spans;
    if (first === undefined || bold === undefined || after === undefined) throw new Error("three runs");
    const glyphs = halfWideGlyphs("abcdefghijklmnopqrstuvwxyzT()$.,0123456789 ");
    const fonts = amounts.fonts.map((font) => ({ ...font, glyphs }));
    openDocument(aDoc({ ...amounts, fonts, spans: [first, bold, { ...after, text: " (costs $5.00)" }] }));
    const screen = await draw();
    await editSpan(screen, "Text is grouped into spans (costs $5.00)");
    const field = screen.getByRole("textbox", { name: /^Change/ });
    await expect.element(field).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}{Alt>}{ArrowDown}{/Alt}");
    await expect
      .element(screen.getByRole("spinbutton").or(screen.getByRole("textbox", { name: /amount/i })))
      .toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(field).toHaveFocus();
  });

  test("Escape puts it back as it was, and focus on the line's one mark", async () => {
    const { screen } = await editLine();
    await userEvent.keyboard("{ArrowRight}xyz{Escape}");
    await expect.element(screen.getByRole("button", { name: SENTENCE })).toHaveFocus();
    expect(editor.store.get().draft).toBeNull();
  });
});
