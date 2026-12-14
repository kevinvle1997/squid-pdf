import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { type RenderResult, render } from "vitest-browser-react";
import { learnDateLanguages } from "../dateNames";
import "@fontsource/figtree/600.css";
import "../../styles/tokens.css";
import "../../styles/base.css";
import { renderStrips } from "../../api/client";
import type { Render } from "../../api/types";
import { A4, aDoc, aFont, aSpan, halfWideGlyphs, SENTENCES } from "../../fixtures";
import { aPageImage } from "../../testing";
import { createEditor, type Editor, undo } from "../editor";
import { fill } from "../words";
import { EditorContext } from "./context";
import { Page } from "./Page";

vi.mock(import("../dateNames"), async (original) => {
  const learnt = await original();
  return { ...learnt, learnDateLanguages: vi.fn(learnt.learnDateLanguages) };
});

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
}));

beforeAll(() => learnDateLanguages());

const WORDS = "Due 14 March 2026";
const due = aSpan({ id: "due", text: WORDS, size: 20, bbox: { x0: 72, y0: 100, x1: 242, y1: 124 }, room_pt: 200 });
const DOC = aDoc({ spans: [due], fonts: [aFont("Times-Roman", { glyphs: halfWideGlyphs(WORDS) })] });
const NO_SEVEN = fill(SENTENCES.missing, { chars: ["7"], font: "Liberation Serif Regular" });
const DAY_NO_SEVEN = fill(SENTENCES.not_in_font, { chars: ["7"] });

let editor: Editor;

beforeEach(async () => {
  vi.mocked(renderStrips)
    .mockReset()
    .mockReturnValue(new Promise<Render>(() => undefined));
  editor = createEditor(new File(["%PDF-"], "invoice.pdf"), DOC, 2);
  await page.viewport(1400, 900);
});

function drawPage() {
  return render(
    <EditorContext.Provider value={editor}>
      <Page index={0} info={A4} shownNumber={1} />
    </EditorContext.Provider>,
  );
}

async function openField(words = WORDS) {
  const screen = await drawPage();
  const mark = screen.getByRole("button", { name: words });
  await expect.element(mark).toBeInTheDocument();
  mark.element().focus();
  await userEvent.keyboard("{Enter}");
  const field = screen.getByRole("textbox", { name: `Change “${words}”` });
  await expect.element(field).toHaveFocus();
  return { screen, field };
}

function reasonIn(screen: RenderResult): HTMLElement | null {
  const under = screen.getByRole("grid").element().nextElementSibling;
  return under?.querySelector<HTMLElement>("[data-shown]") ?? null;
}

describe("a date in the field", () => {
  test("Alt+Down opens the calendar in the slip, beside the field, on the date's own day", async () => {
    const { screen } = await openField();
    const control = screen.getByRole("button", { name: "Date" });
    await expect.element(control).toHaveAttribute("aria-expanded", "false");
    await userEvent.keyboard("{Alt>}{ArrowDown}{/Alt}");
    await expect.element(control).toHaveAttribute("aria-expanded", "true");
    const fourteenth = screen.getByRole("button", { name: /March 14, 2026/ });
    await expect.element(fourteenth).toHaveFocus();
    await expect.element(screen.getByRole("heading", { name: "March 2026" })).toBeVisible();
    await expect.element(screen.getByText("looks identical")).toBeVisible();
  });

  test("Alt+Down with the caret in a line's second date opens the calendar on that one, and a day chosen is written there", async () => {
    const words = "From 14 March 2026 to 16 March 2026";
    const lease = aSpan({ id: "due", text: words, size: 12, bbox: due.bbox, room_pt: 400 });
    editor = createEditor(new File(["%PDF-"], "lease.pdf"), aDoc({ spans: [lease], fonts: DOC.fonts }), 2);
    const { screen, field } = await openField(words);
    await expect.element(screen.getByRole("button", { name: "Date" })).toBeVisible();
    await userEvent.keyboard("{End}{ArrowLeft}{Alt>}{ArrowDown}{/Alt}");
    await expect.element(screen.getByRole("button", { name: /March 16, 2026/ })).toHaveFocus();
    await userEvent.keyboard("{ArrowLeft}{Enter}");
    await expect.element(field).toHaveValue("From 14 March 2026 to 15 March 2026");
    await expect.element(field).toHaveFocus();
  });

  test("Alt+Down with the calendar open on the first date goes back to it, the caret in the second or not", async () => {
    const words = "From 14 March 2026 to 16 March 2026";
    const lease = aSpan({ id: "due", text: words, size: 12, bbox: due.bbox, room_pt: 400 });
    editor = createEditor(new File(["%PDF-"], "lease.pdf"), aDoc({ spans: [lease], fonts: DOC.fonts }), 2);
    const { screen, field } = await openField(words);
    await screen.getByRole("button", { name: "Date" }).click();
    await expect.element(screen.getByRole("button", { name: /March 14, 2026/ })).toHaveFocus();
    await field.click();
    await expect.element(field).toHaveFocus();
    await userEvent.keyboard("{End}{ArrowLeft}{Alt>}{ArrowDown}{/Alt}");
    await expect.element(screen.getByRole("button", { name: /March 14, 2026/ })).toHaveFocus();
  });

  test("Alt+Down with the caret in the amount opens its number field, though the control shown is the date's", async () => {
    const words = "Due 14 March 2026, total 1.250,00 €";
    const both = aSpan({ id: "due", text: words, size: 12, bbox: due.bbox, room_pt: 400 });
    editor = createEditor(new File(["%PDF-"], "invoice.pdf"), aDoc({ spans: [both], fonts: DOC.fonts }), 2);
    const { screen, field } = await openField(words);
    await expect.element(screen.getByRole("button", { name: "Date" })).toBeVisible();
    await userEvent.keyboard("{End}{Alt>}{ArrowDown}{/Alt}");
    await expect.element(screen.getByRole("textbox", { name: "Amount" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(field).toHaveFocus();
    await userEvent.keyboard(`{Home}${"{ArrowRight}".repeat("Due 1".length)}{Alt>}{ArrowDown}{/Alt}`);
    await expect.element(screen.getByRole("button", { name: /March 14, 2026/ })).toHaveFocus();
  });

  test("a day the font can't write is marked, and says why in a few words before it's chosen", async () => {
    const { screen } = await openField();
    await userEvent.keyboard("{Alt>}{ArrowDown}{/Alt}");
    const seventeenth = screen.getByRole("button", { name: /March 17, 2026/ });
    await expect.element(seventeenth).toBeVisible();
    await userEvent.hover(seventeenth);
    await expect.poll(() => reasonIn(screen)?.textContent).toBe(DAY_NO_SEVEN);
    await userEvent.keyboard("{ArrowRight}{ArrowRight}{ArrowRight}");
    expect(editor.store.get().announcement.text).toBe(DAY_NO_SEVEN);
  });

  test("choosing a day writes the field, the verdict follows, focus is back; Enter adds one replace, one undo takes it off", async () => {
    const { screen, field } = await openField();
    await userEvent.keyboard("{Alt>}{ArrowDown}{/Alt}");
    await screen.getByRole("button", { name: /March 17, 2026/ }).click();

    await expect.element(field).toHaveValue("Due 17 March 2026");
    await expect.element(field).toHaveFocus();
    await expect.element(screen.getByText(NO_SEVEN)).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Date" })).toHaveAttribute("aria-expanded", "false");

    await userEvent.keyboard("{Enter}");
    expect(editor.store.get().history.done).toEqual([
      [{ id: 1, edit: { kind: "replace", span_id: "due", text: "Due 17 March 2026" } }],
    ]);
    undo(editor);
    expect(editor.store.get().reading.spans.get("due")).toBeUndefined();
  });

  test("Ctrl+Z in the field takes back a day chosen, then the typing before it, and Ctrl+Shift+Z writes both again", async () => {
    const { screen, field } = await openField();
    await userEvent.keyboard("{End} March");
    await userEvent.keyboard("{Alt>}{ArrowDown}{/Alt}");
    await screen.getByRole("button", { name: /March 16, 2026/ }).click();
    await expect.element(field).toHaveValue("Due 16 March 2026 March");
    await expect.element(field).toHaveFocus();

    await userEvent.keyboard("{Control>}z{/Control}");
    await expect.element(field).toHaveValue("Due 14 March 2026 March");
    await userEvent.keyboard("{Control>}z{/Control}");
    await expect.element(field).toHaveValue(WORDS);
    await userEvent.keyboard("{Control>}{Shift>}z{/Shift}{/Control}{Control>}{Shift>}z{/Shift}{/Control}");
    await expect.element(field).toHaveValue("Due 16 March 2026 March");
    expect(editor.store.get().history.done).toEqual([]);
  });

  test("Escape closes the calendar and keeps the typing, focus back in the field", async () => {
    const { screen, field } = await openField();
    await userEvent.keyboard("{Alt>}{ArrowDown}{/Alt}");
    await expect.element(screen.getByRole("button", { name: /March 14, 2026/ })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(field).toHaveFocus();
    await expect.element(screen.getByRole("button", { name: "Date" })).toHaveAttribute("aria-expanded", "false");
    expect(editor.store.get().draft?.text).toBe(WORDS);
  });
});

describe("an amount in the field", () => {
  const BOTH = "Due 14 March 2026, total 1.250,00 €";

  const PASTED = "INVOICE NUMBER ABCDEFGHIJKLMNOP: ";

  function holdBackDates(words = BOTH): () => void {
    let learnt: () => void = () => undefined;
    vi.mocked(learnDateLanguages).mockReturnValueOnce(new Promise<void>((done) => (learnt = done)));
    const both = aSpan({ id: "due", text: words, size: 12, bbox: due.bbox, room_pt: 400 });
    const glyphs = halfWideGlyphs(`${words}${PASTED}0123456789`);
    editor = createEditor(
      new File(["%PDF-"], "invoice.pdf"),
      aDoc({ spans: [both], fonts: [aFont("Times-Roman", { glyphs })] }),
      2,
    );
    return () => learnt();
  }

  async function backInTheField(words = BOTH) {
    const learnt = holdBackDates(words);
    const { screen, field } = await openField(words);
    await screen.getByRole("button", { name: "Amount" }).click();
    await expect.element(screen.getByRole("textbox", { name: "Amount" })).toHaveFocus();
    learnt();
    await expect.poll(() => editor.store.get().dates).not.toBeNull();
    await field.click();
    await expect.element(field).toHaveFocus();
    return { screen, field };
  }

  test("has no control where a unit's letter makes its number another: $1.2M is no $1", async () => {
    const words = "Cut spend by 31% ($1.2M a year)";
    const spend = aSpan({ id: "due", text: words, size: 12, bbox: due.bbox, room_pt: 400 });
    editor = createEditor(new File(["%PDF-"], "resume.pdf"), aDoc({ spans: [spend], fonts: DOC.fonts }), 2);
    const { screen } = await openField(words);
    await expect.element(screen.getByRole("button", { name: "Redact" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Amount" }).query()).toBeNull();
  });

  test("open, closes once its amount is typed away, focus staying in the field", async () => {
    const { screen, field } = await backInTheField();

    await field.fill("Due 14 March 2026, total");
    await expect.element(screen.getByRole("button", { name: "Date" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Date" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("grid").query()).toBeNull();
    await expect.element(field).toHaveFocus();
    expect(editor.store.get().focusTo).toBeNull();
  });

  test.each([
    { how: "then Enter", keys: "1.350,00{Enter}" },
    { how: "then Tab", keys: "1.350,00{Tab}" },
    { how: "cut and pasted back", keys: "1.350,00{ControlOrMeta>}axv{/ControlOrMeta}" },
  ])("typed in its number field as the page writes amounts, $how, is read as the page would be", async ({ keys }) => {
    const words = "Pay 1.250,00 €";
    const amount = aSpan({ id: "due", text: words, size: 20, bbox: due.bbox, room_pt: 200 });
    editor = createEditor(
      new File(["%PDF-"], "invoice.pdf"),
      aDoc({ spans: [amount], fonts: [aFont("Times-Roman", { glyphs: halfWideGlyphs(`${words}0123456789`) })] }),
      2,
    );
    const { screen } = await openField(words);
    await screen.getByRole("button", { name: "Amount" }).click();
    await expect.element(screen.getByRole("textbox", { name: "Amount" })).toHaveFocus();
    await userEvent.keyboard(`{ControlOrMeta>}a{/ControlOrMeta}${keys}`);
    await expect.poll(() => editor.store.get().draft?.text).toBe("Pay 1.350,00 €");
  });

  test("Enter in its number field writes it as the page writes amounts, and focus goes back to the field", async () => {
    const words = "Pay 1.250,00 €";
    const amount = aSpan({ id: "due", text: words, size: 20, bbox: due.bbox, room_pt: 200 });
    editor = createEditor(
      new File(["%PDF-"], "invoice.pdf"),
      aDoc({ spans: [amount], fonts: [aFont("Times-Roman", { glyphs: halfWideGlyphs(`${words}0123456789`) })] }),
      2,
    );
    const { screen, field } = await openField(words);
    await screen.getByRole("button", { name: "Amount" }).click();
    const number = screen.getByRole("textbox", { name: "Amount" });
    await expect.element(number).toHaveFocus();
    await number.fill("980.5");
    await userEvent.keyboard("{Enter}");
    await expect.element(field).toHaveValue("Pay 980,50 €");
    await expect.element(field).toHaveFocus();
  });

  test("Ctrl+Z in the field takes back an amount its number field wrote", async () => {
    const words = "Pay 1.250,00 €";
    const amount = aSpan({ id: "due", text: words, size: 20, bbox: due.bbox, room_pt: 200 });
    editor = createEditor(
      new File(["%PDF-"], "invoice.pdf"),
      aDoc({ spans: [amount], fonts: [aFont("Times-Roman", { glyphs: halfWideGlyphs(`${words}0123456789`) })] }),
      2,
    );
    const { screen, field } = await openField(words);
    await screen.getByRole("button", { name: "Amount" }).click();
    await screen.getByRole("textbox", { name: "Amount" }).fill("980.5");
    await userEvent.keyboard("{Enter}");
    await expect.element(field).toHaveValue("Pay 980,50 €");
    await expect.element(field).toHaveFocus();
    await userEvent.keyboard("{Control>}z{/Control}");
    await expect.element(field).toHaveValue(words);
  });

  test("has its control as the edit starts, before the languages behind dates are learnt", async () => {
    vi.mocked(learnDateLanguages).mockReturnValueOnce(new Promise<void>(() => undefined));
    const words = "Pay 1.250,00 €";
    const amount = aSpan({ id: "due", text: words, size: 20, bbox: due.bbox, room_pt: 200 });
    editor = createEditor(new File(["%PDF-"], "invoice.pdf"), aDoc({ spans: [amount], fonts: DOC.fonts }), 2);
    const { screen } = await openField(words);
    await expect.element(screen.getByRole("button", { name: "Amount" })).toBeVisible();
  });

  test("under a thousand, raised past it, is grouped as the document's other amounts are", async () => {
    const words = "Sales tax $812.00";
    const tax = aSpan({ id: "due", text: words, size: 20, bbox: due.bbox, room_pt: 200 });
    const subtotal = aSpan({ id: "subtotal", text: "Subtotal $8,547.38", bbox: { ...due.bbox, y0: 60, y1: 84 } });
    const glyphs = halfWideGlyphs(`${words},0123456789`);
    editor = createEditor(
      new File(["%PDF-"], "invoice.pdf"),
      aDoc({ spans: [subtotal, tax], fonts: [aFont("Times-Roman", { glyphs })] }),
      2,
    );
    const { screen, field } = await openField(words);
    await screen.getByRole("button", { name: "Amount" }).click();
    const number = screen.getByRole("textbox", { name: "Amount" });
    await expect.element(number).toHaveFocus();
    await number.fill("1012");
    await userEvent.keyboard("{Enter}");
    await expect.element(field).toHaveValue("Sales tax $1,012.00");
  });
});

describe("an amount the page wrote with no decimals", () => {
  test.each([
    { words: "Round figure: $1,234", keys: "2345.67", written: "Round figure: $2,345.67" },
    { words: "Yen price: ¥12,000", keys: "13500.5", written: "Yen price: ¥13,500.5" },
  ])("takes a decimal point typed into its number field, and writes $written", async ({ words, keys, written }) => {
    const amount = aSpan({ id: "due", text: words, size: 20, bbox: due.bbox, room_pt: 200 });
    editor = createEditor(
      new File(["%PDF-"], "invoice.pdf"),
      aDoc({ spans: [amount], fonts: [aFont("Times-Roman", { glyphs: halfWideGlyphs(`${words}.0123456789`) })] }),
      2,
    );
    const { screen, field } = await openField(words);
    await screen.getByRole("button", { name: "Amount" }).click();
    await expect.element(screen.getByRole("textbox", { name: "Amount" })).toHaveFocus();
    await userEvent.keyboard(`{ControlOrMeta>}a{/ControlOrMeta}${keys}{Enter}`);
    await expect.element(field).toHaveValue(written);
  });
});
