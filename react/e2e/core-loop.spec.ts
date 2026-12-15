import { readFile } from "node:fs/promises";
import AxeBuilder from "@axe-core/playwright";
import { type Download, expect, type Locator, type Page } from "@playwright/test";
import type { Document } from "../src/api/types";
import { aProblem } from "../src/fixtures";
import { choose, open, SAMPLE, type Upload } from "./open";
import { test } from "./policy";

const LINE = "This agreement is made on 14 March 2026 between";

function threePages(): Upload {
  const lines = ["First page", "Second page", "Third page"];
  const kids = lines.map((_, index) => `${4 + 2 * index} 0 R`).join(" ");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${kids}] /Count ${lines.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ...lines.flatMap((line, index) => {
      const content = `BT /F1 24 Tf 72 720 Td (${line}) Tj ET`;
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + 2 * index} 0 R >>`,
        `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
      ];
    }),
  ];
  return pdfOf("three.pdf", objects);
}

function boldSentence(): Upload {
  const content = String.raw`BT /F1 12 Tf 72 720 Td (Text is grouped into ) Tj /F2 12 Tf (spans) Tj /F1 12 Tf ( \(one style\).) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  return pdfOf("bold.pdf", objects);
}

function pdfOf(name: string, objects: readonly string[]): Upload {
  let pdf = "%PDF-1.4\n";
  const places = objects.map((object, index) => {
    const place = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return place;
  });
  const xref = pdf.length;
  const rows = places.map((place) => `${String(place).padStart(10, "0")} 00000 n \n`).join("");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${rows}`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return { name, mimeType: "application/pdf", buffer: Buffer.from(pdf, "latin1") };
}

async function reread(page: Page, pdf: Uint8Array): Promise<Document> {
  return page.evaluate(
    async (sent) => {
      const response = await fetch("/api/documents", {
        method: "POST",
        headers: { "content-type": "application/pdf" },
        body: new Uint8Array(sent),
      });
      return (await response.json()) as Document;
    },
    [...pdf],
  );
}

async function bytesOf(download: Download): Promise<Uint8Array> {
  return readFile(await download.path());
}

async function exportedDocument(page: Page): Promise<Document> {
  const downloading = page.waitForEvent("download");
  await page.keyboard.press("ControlOrMeta+s");
  return reread(page, await bytesOf(await downloading));
}

function wordsOf(doc: Document): string {
  return doc.spans.map((span) => span.text).join(" ");
}

async function seriousProblems(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  return violations.filter((found) => found.impact === "serious" || found.impact === "critical");
}

async function startEdit(page: Page, { line = LINE, exact = false } = {}): Promise<Locator> {
  await page.getByRole("button", { name: line, exact }).focus();
  await page.keyboard.press("Enter");
  return page.getByRole("textbox", { name: `Change “${line}”` });
}

/** The share of a mark's picture that is light, as paper is: words under it are read only where it is. */
async function lightShareOf(mark: Locator): Promise<number> {
  const picture = (await mark.screenshot()).toString("base64");
  return mark.page().evaluate(async (png) => {
    const bytes = Uint8Array.from(atob(png), (byte) => byte.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const drawing = new OffscreenCanvas(image.width, image.height).getContext("2d");
    if (drawing === null) throw new Error("the browser draws on a canvas");
    drawing.drawImage(image, 0, 0);
    const { data } = drawing.getImageData(0, 0, image.width, image.height);
    let light = 0;
    for (let at = 0; at < data.length; at += 4) {
      if ((data[at] ?? 0) + (data[at + 1] ?? 0) + (data[at + 2] ?? 0) > 3 * 128) light += 1;
    }
    return (4 * light) / data.length;
  }, picture);
}

async function edit(page: Page, text: string) {
  const field = await startEdit(page);
  await field.fill(text);
  await field.press("Enter");
}

test("the landing takes a PDF anywhere, and nothing on it fails an accessibility check", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveAccessibleName("Drop a PDF here");
  expect(await seriousProblems(page)).toEqual([]);
});

test("an opened PDF shows its pages, with every span marked", async ({ page }) => {
  await open(page);
  await expect(page.getByRole("region", { name: "Page 2" })).toBeAttached();
  const image = page.getByRole("region", { name: "Page 1" }).locator("img").first();
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await expect(page.getByRole("button", { name: LINE })).toBeVisible();
  expect(await seriousProblems(page)).toEqual([]);
});

test("a span in a similar font says so as its edit starts, until its font's warning is muted", async ({ page }) => {
  await open(page);
  await page.mouse.move(0, 0);
  const heading = page.getByRole("button", { name: "SERVICES AGREEMENT" });
  await heading.hover();
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await heading.focus();
  await page.keyboard.press("Enter");
  const note = page.getByRole("region", { name: "Page 1" }).getByText(/Edits here use Liberation Serif Bold/);
  await expect(note).toBeVisible();
  await page.getByRole("button", { name: "Don't show again for this font" }).click();
  await expect(note).toHaveCount(0);
  await expect(page.getByText("a similar font", { exact: true })).toBeVisible();
});

test("an edit is drawn by the server, and undo puts the original back", async ({ page }) => {
  await open(page);
  await edit(page, "This agreement is made on 2 April 2026 between");
  await expect(page.locator("img[data-strip]")).toHaveCount(1);
  await expect(page.getByText("1 change")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "This agreement is made on 2 April 2026 between", exact: true }),
  ).toBeFocused();
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Undo: “This agreement is made on 2 April 2026/ })).toBeVisible();

  await page.keyboard.press("Control+z");
  await expect(page.locator("img[data-strip]")).toHaveCount(0);
  await expect(page.getByText("1 change")).toHaveCount(0);

  await page.keyboard.press("Control+Shift+z");
  await expect(page.locator("img[data-strip]")).toHaveCount(1);
});

test("a reload loses nothing: the landing offers the document persisted here, and it opens again with its change", async ({
  page,
}) => {
  await open(page);
  const changed = "This agreement is made on 2 April 2026 between";
  await edit(page, changed);
  await expect(page.locator("img[data-strip]")).toHaveCount(1);
  await page.reload();

  await page.getByRole("button", { name: "Open it again" }).click();
  await expect(page.getByRole("button", { name: changed, exact: true })).toBeVisible();
  await expect(page.getByText("1 change")).toBeVisible();
  await expect(page.locator("img[data-strip]")).toHaveCount(1);
});

test("a span edited back to its own words is untouched: nothing is drawn over it", async ({ page }) => {
  await open(page);
  await edit(page, "This agreement is made on 2 April 2026 between");
  await expect(page.locator("img[data-strip]")).toHaveCount(1);
  const field = await startEdit(page, { line: "This agreement is made on 2 April 2026 between", exact: true });
  await field.fill(LINE);
  await field.press("Enter");
  await expect(page.locator("img[data-strip]")).toHaveCount(0);
  await expect(page.getByText("1 change")).toHaveCount(0);
});

test("a render lost to the network is asked for again when the connection comes back", async ({ page, context }) => {
  await open(page);
  await page.route("**/render", (route) => route.abort("internetdisconnected"));
  await edit(page, "This agreement is made on 2 April 2026 between");
  const unreachable = "Couldn't reach the server.";
  await expect(page.getByRole("paragraph").filter({ hasText: unreachable })).toBeVisible();
  await expect(page.getByRole("status")).toContainText(unreachable);
  await expect(page.locator("[data-preview]")).toHaveCount(1);

  await page.unroute("**/render");
  await context.setOffline(true);
  await context.setOffline(false);
  await expect(page.locator("img[data-strip]")).toHaveCount(1);
  await expect(page.locator("[data-preview]")).toHaveCount(0);
});

test("a page image the server refuses says why on the page, and comes back with the connection", async ({
  page,
  context,
}) => {
  const busy = "We can't work on files right now. Try again in a few minutes.";
  await page.route("**/pages/**", (route) =>
    route.fulfill({ status: 503, contentType: "application/problem+json", body: JSON.stringify(aProblem(503, busy)) }),
  );
  await open(page);
  const first = page.getByRole("region", { name: "Page 1" });
  await expect(first.getByText(busy)).toBeVisible();
  await expect(page.getByRole("status")).toContainText(busy);

  await page.unroute("**/pages/**");
  await context.setOffline(true);
  await context.setOffline(false);
  await expect(first.getByText(busy)).toHaveCount(0);
  await expect(first.locator("img").first()).toBeVisible();
});

test("a file chosen while the connection is down says so, and the next opens styled, its marks on the page", async ({
  page,
  context,
}) => {
  await page.goto("/");
  await context.setOffline(true);
  await choose(page);
  await expect(page.getByRole("status")).toContainText("Couldn't reach the server.");

  await context.setOffline(false);
  await choose(page);
  const first = page.getByRole("region", { name: "Page 1", exact: true });
  await expect(first).toBeVisible();
  const image = first.locator("img").first();
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  const [sheet, mark] = [await image.boundingBox(), await page.getByRole("button", { name: LINE }).boundingBox()];
  if (sheet === null || mark === null) throw new Error("the first page and its mark are drawn");
  // Without the editor's stylesheet the marks pile up under the page.
  expect(mark.y + mark.height).toBeLessThan(sheet.y + sheet.height);
});

test("a change put back from the margin leaves the page as it was", async ({ page }) => {
  await open(page);
  await edit(page, "This agreement is made on 2 April 2026 between");
  await page.getByRole("button", { name: /^Undo: “This agreement/ }).click();
  await expect(page.locator("img[data-strip]")).toHaveCount(0);
});

test("Cmd+S downloads the edited PDF under its own name, marked edited", async ({ page }) => {
  await open(page);
  await edit(page, "This agreement is made on 2 April 2026 between");
  await expect(page.locator("img[data-strip]")).toHaveCount(1);
  const downloading = page.waitForEvent("download");
  await page.keyboard.press("Control+s");
  const download = await downloading;
  expect(download.suggestedFilename()).toBe("sample, edited.pdf");
  const bytes = await bytesOf(download);
  expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
  await expect(page.getByRole("paragraph").filter({ hasText: "Downloaded sample, edited.pdf." })).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("Downloaded sample, edited.pdf.");
});

test("a date changed through the calendar downloads in the file's own font, and nothing fails an accessibility check", async ({
  page,
}) => {
  await open(page);
  const line = "Delivery begins 14 March 2026 and runs eighteen months.";
  const field = await startEdit(page, { line });
  await expect(page.getByRole("button", { name: "Date" })).toBeVisible();
  await field.press("Alt+ArrowDown");
  await expect(page.getByRole("button", { name: /March 14, 2026/ })).toBeFocused();
  await page.getByRole("button", { name: /March 17, 2026/ }).hover();
  await expect(page.locator("[data-slip]").getByText("no 7 in this font", { exact: true })).toBeVisible();
  expect(await seriousProblems(page)).toEqual([]);

  await page.getByRole("button", { name: /March 16, 2026/ }).click();
  const changed = "Delivery begins 16 March 2026 and runs eighteen months.";
  await expect(field).toHaveValue(changed);
  await expect(field).toBeFocused();
  await field.press("Enter");
  await expect(page.locator("img[data-strip]")).toHaveCount(1);

  const [before, after] = [await reread(page, await readFile(SAMPLE)), await exportedDocument(page)];
  const original = before.spans.find((span) => span.text === line);
  const edited = after.spans.find((span) => span.text === changed);
  const letters = (name = "") => name.replace(/^[A-Z]{6}\+/, "").replace(/[^A-Za-z]/g, "");
  expect(letters(edited?.font)).toBe(letters(original?.font));
  expect(edited?.fidelity).toBe("exact");
});

test("a typed signature in Caveat Bold exports, and the reopened file draws it in that face", async ({ page }) => {
  await open(page);
  const shape = page.getByRole("region", { name: "Page 1" }).locator("[style*='aspect-ratio']");
  const sheet = await shape.first().boundingBox();
  if (sheet === null) throw new Error("the first page is drawn");
  await page.mouse.dblclick(sheet.x + sheet.width * 0.3, sheet.y + sheet.height * 0.4);
  const field = page.getByRole("textbox", { name: "New text" });
  await expect(field).toBeFocused();
  await page.keyboard.type("M. Halvorsen");
  await page.getByRole("option", { name: "Caveat Bold" }).click();
  await expect(field).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "M. Halvorsen", exact: true })).toBeVisible();
  await expect(page.locator("img[data-strip]")).toHaveCount(1);

  const { spans } = await exportedDocument(page);
  expect(spans.map(({ text, font }) => ({ text, font }))).toContainEqual({ text: "M. Halvorsen", font: "Caveat-Bold" });
});

test("Cmd+Delete redacts a line, and the file downloaded no longer has its words", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: LINE }).focus();
  await page.keyboard.press("ControlOrMeta+Backspace");
  await expect(page.getByRole("button", { name: `${LINE} (redacted)` })).toBeFocused();
  await expect(page.locator("img[data-strip]")).toHaveCount(1);

  const redacted = await exportedDocument(page);
  expect(redacted.spans.length).toBeGreaterThan(0);
  expect(wordsOf(redacted)).not.toContain("This agreement is made");
});

test("Words selected in a line's field are all Cmd+Delete redacts, and the file keeps the rest of the line", async ({
  page,
}) => {
  await open(page);
  const field = await startEdit(page);
  await expect(field).toBeFocused();
  const date = "14 March 2026";
  const start = LINE.indexOf(date);
  const selected = { start, end: start + date.length };
  await field.evaluate((input: HTMLInputElement, at) => input.setSelectionRange(at.start, at.end), selected);
  await page.keyboard.press("ControlOrMeta+Backspace");
  await expect(page.getByRole("button", { name: `${LINE} Redacted “${date}”.` })).toBeFocused();
  await expect(page.locator("img[data-strip]")).toHaveCount(1);

  const words = wordsOf(await exportedDocument(page));
  expect(words).toContain("This agreement is made on");
  expect(words).toContain("between Wescott");
  expect(words.split(date)).toHaveLength(2);
});

test("Split here downloads two files, each with only its pages, and the edit in the one it's on", async ({ page }) => {
  await open(page);
  await edit(page, "This agreement is made on 9 June 2026 between");
  const downloads: Download[] = [];
  page.on("download", (download) => downloads.push(download));
  await page.getByRole("button", { name: "Split after page 1" }).click();
  await expect.poll(() => downloads.length).toBe(2);
  const [first, second] = downloads as [Download, Download];
  expect([first.suggestedFilename(), second.suggestedFilename()]).toEqual(["sample, page 1.pdf", "sample, page 2.pdf"]);
  const [before, after] = [await reread(page, await bytesOf(first)), await reread(page, await bytesOf(second))];
  expect([before.pages.length, after.pages.length]).toEqual([1, 1]);
  expect(wordsOf(before)).toContain("9 June 2026");
  expect(wordsOf(after)).not.toContain("9 June 2026");
});

test("a page deleted in the editor is missing from the download, and its slip passes an accessibility check", async ({
  page,
}) => {
  await open(page);
  await page.getByRole("button", { name: "Delete page 1", exact: true }).click();
  await expect(page.getByRole("main").getByText("Page 1 is left out of the download")).toBeVisible();
  await expect(page.getByRole("button", { name: "Put back page 1", exact: true })).toBeFocused();
  expect(await seriousProblems(page)).toEqual([]);

  const kept = await exportedDocument(page);
  expect(kept.pages.length).toBe(1);
  expect(wordsOf(kept)).toContain("Schedule 1");
  expect(wordsOf(kept)).not.toContain("SERVICES AGREEMENT");
});

test("Split here after a page is deleted downloads the pages as shown, the deleted page in neither", async ({
  page,
}) => {
  await open(page, threePages());
  await page.getByRole("button", { name: "Delete page 2", exact: true }).click();
  const downloads: Download[] = [];
  page.on("download", (download) => downloads.push(download));
  await page.getByRole("button", { name: "Split after page 1" }).click();
  await expect.poll(() => downloads.length).toBe(2);
  const [first, second] = downloads as [Download, Download];
  expect([first.suggestedFilename(), second.suggestedFilename()]).toEqual(["three, page 1.pdf", "three, page 3.pdf"]);
  const [before, after] = [await reread(page, await bytesOf(first)), await reread(page, await bytesOf(second))];
  expect([before.pages.length, after.pages.length]).toEqual([1, 1]);
  expect([wordsOf(before), wordsOf(after)]).toEqual(["First page", "Third page"]);
});

test("find counts a date on both pages, Change all changes both, and the undo its bar names puts both back", async ({
  page,
}) => {
  await open(page);
  await page.keyboard.press("Control+f");
  await page.getByRole("textbox", { name: "Find" }).fill("14 March 2026");
  const bar = page.getByRole("search", { name: "Find and replace" });
  await expect(bar.getByText(/^2 places\b/)).toBeVisible();
  await page.getByRole("textbox", { name: "Change to" }).fill("15 March 2026");
  await bar.getByRole("button", { name: "Change all" }).click();
  await expect(page.locator("img[data-strip]")).toHaveCount(2);
  await expect(
    page.getByRole("button", { name: "Delivery begins 15 March 2026 and runs eighteen months.", exact: true }),
  ).toBeAttached();

  await expect(bar.getByText("puts them all back.")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Change to" })).toBeFocused();
  await page.keyboard.press("Control+z");
  await expect(page.locator("img[data-strip]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: LINE })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Change to" })).toHaveValue("15 March 2026");
});

test.describe("in a dark high-contrast theme", () => {
  test.use({ colorScheme: "dark", forcedColors: "active" });
  // A picture taken in WebKit adds a style of Playwright's own, which the page's policy refuses.
  test.skip(({ browserName }) => browserName !== "chromium", "the marks' pictures are read in Chromium");

  test("a line pointed at, a place found and a place shown from the count keep their words in view", async ({
    page,
  }) => {
    await open(page);
    const line = page.getByRole("button", { name: LINE });
    await line.hover();
    await expect.poll(() => lightShareOf(line)).toBeGreaterThan(0.5);

    await page.keyboard.press("Control+f");
    await page.getByRole("textbox", { name: "Find" }).fill("14 March 2026");
    await expect.poll(() => lightShareOf(page.locator("[data-found]").first())).toBeGreaterThan(0.5);
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: /similar font/ }).click();
    await page
      .getByRole("button", { name: /^Show the places in/ })
      .first()
      .click();
    await page.keyboard.press("Escape");
    await expect.poll(() => lightShareOf(page.locator("[data-shown]").first())).toBeGreaterThan(0.5);
  });
});

test("Cmd+S while still typing exports the edit being typed", async ({ page }) => {
  await open(page);
  await (await startEdit(page)).fill("This agreement is made on 3 May 2026 between");
  const sent = page.waitForRequest((request) => request.url().endsWith("/export"));
  const downloading = page.waitForEvent("download");
  await page.keyboard.press("Control+s");
  expect((await sent).postData()).toContain("3 May 2026");
  await downloading;
});

test("typing previews in a similar font, says a trouble once, and Tab goes on to the next span", async ({ page }) => {
  await open(page);
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/render", async (route) => {
    await held;
    await route.continue();
  });
  const field = await startEdit(page);
  await field.evaluate((input: HTMLInputElement) => input.setSelectionRange(input.value.length, input.value.length));
  await field.pressSequentially("xxx");
  await expect(page.getByRole("status")).toHaveText(
    "about 3% too long for its place: shorten it, or it runs into what's beside it; Up or Down chooses how it fits",
  );
  await field.fill("This agreement is made on 2 April 2026 between");

  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Wescott Analytics Ltd and Lindqvist & Rowe LLP." })).toBeFocused();
  const preview = page.locator("[data-preview]");
  expect(await preview.evaluate((drawn) => getComputedStyle(drawn).fontFamily)).toContain("preview Liberation Serif");
  release();
  await expect(page.locator("img[data-strip]")).toHaveCount(1);
  await expect(preview).toHaveCount(0);
});

test("a line with a bold word is edited in one field, each run in its own face, and exports with the word still bold", async ({
  page,
}) => {
  await open(page, boldSentence());
  const sentence = "Text is grouped into spans (one style).";
  const field = await startEdit(page, { line: sentence });
  await expect(field).toBeFocused();
  await page.keyboard.press("ArrowRight");
  for (const _letter of " (one style).") await page.keyboard.press("ArrowLeft");
  await page.keyboard.type("!");
  const runs = field.locator("[data-run]");
  const words = () => runs.evaluateAll((each) => each.map((run) => run.textContent));
  await expect.poll(words).toEqual(["Text is grouped into ", "spans!", " (one style)."]);
  const faces = await runs.evaluateAll((each) => each.map((run) => getComputedStyle(run).fontFamily));
  expect(faces[1]).not.toBe(faces[0]);
  expect(await seriousProblems(page)).toEqual([]);

  await field.press("Enter");
  await expect(page.locator("img[data-strip]")).toHaveCount(1);
  const { spans } = await exportedDocument(page);
  const fontsOf = (text: string) => spans.filter((span) => span.text === text).map((span) => span.font);
  expect(fontsOf("spans!")).toEqual([expect.stringMatching(/Bold/)]);
  for (const regular of ["Text is grouped into ", " (one style)."]) {
    expect(fontsOf(regular)).toEqual([expect.not.stringMatching(/Bold/)]);
  }
});

test("a whole line typed over itself with one word changed keeps every other run in its own face", async ({ page }) => {
  await open(page, boldSentence());
  const field = await startEdit(page, { line: "Text is grouped into spans (one style)." });
  await field.fill("Text is grouped into spans (one look).");
  const runs = field.locator("[data-run]");
  const words = () => runs.evaluateAll((each) => each.map((run) => run.textContent));
  await expect.poll(words).toEqual(["Text is grouped into ", "spans", " (one look)."]);

  await field.press("Enter");
  await expect(page.locator("img[data-strip]")).toHaveCount(1);
  const { spans } = await exportedDocument(page);
  const fontsOf = (text: string) => spans.filter((span) => span.text === text).map((span) => span.font);
  expect(fontsOf("spans")).toEqual([expect.stringMatching(/Bold/)]);
});

test("Change all in a line's bold word exports with the rest of the line moved along to it", async ({ page }) => {
  await open(page, boldSentence());
  await page.keyboard.press("Control+f");
  await page.getByRole("textbox", { name: "Find" }).fill("spans");
  await page.getByRole("textbox", { name: "Change to" }).fill("span");
  await page.getByRole("search", { name: "Find and replace" }).getByRole("button", { name: "Change all" }).click();
  await expect(page.locator("img[data-strip]")).toHaveCount(1);
  const { spans } = await exportedDocument(page);
  const after = spans.find((span) => span.text.startsWith(" (one style)"));
  // Where "span" ends: past "Text is grouped into " from the line's start at 72, by Helvetica's widths at 12 pt.
  expect(after?.origin[0]).toBeCloseTo(208.73, 1);
});

test("a line split before a word exports with that word, and all after it, where it was", async ({ page }) => {
  await open(page, boldSentence());
  const sentence = "Text is grouped into spans (one style).";
  await expect(await startEdit(page, { line: sentence })).toBeFocused();
  // Every word selected: Left goes to the line's start, and Right from there to the one split before.
  await page.keyboard.press("ArrowLeft");
  for (const _letter of "Text is ") await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+Enter");
  const field = page.getByRole("textbox", { name: "Change “Text is ”" });
  await expect(field).toBeFocused();
  // Far shorter than what was there, so the file's reading has the words after the split as a span of their own.
  for (const _letter of "ext is ") await page.keyboard.press("Backspace");
  await page.keyboard.type(" ");
  expect(await seriousProblems(page)).toEqual([]);

  await field.press("Enter");
  await expect(page.locator("img[data-strip]")).toHaveCount(1);
  const { spans } = await exportedDocument(page);
  const startOf = (words: string) => spans.find((span) => span.text.startsWith(words))?.origin[0];
  // Where "grouped" starts: past "Text is " from the line's start at 72, by Helvetica's widths at 12 pt.
  expect(startOf("grouped")).toBeCloseTo(110.68, 1);
  expect(startOf("T ")).toBe(72);
});
