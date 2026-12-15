import { expect, type Locator, type Page } from "@playwright/test";
import { open } from "./open";
import { test } from "./policy";

const DATED = "This agreement is made on 14 March 2026 between";

test.describe("on a touch screen", () => {
  // Not a device's descriptor, which would pin the browser too.
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test("the bar lists no shortcuts, ? opens none, and Export carries no key", async ({ page }) => {
    await open(page);
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
    await expect(page.getByRole("button", { name: "Keyboard shortcuts", includeHidden: true })).toHaveCount(0);
    await page.keyboard.press("?");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const keycap = page.getByRole("button", { name: /^Export/ }).locator("kbd");
    await expect(keycap).toBeAttached();
    await expect(keycap).toBeHidden();
  });

  test("a page's delete button is a finger wide, offers no key, and a tap deletes at once", async ({ page }) => {
    await open(page);
    const button = page.getByRole("button", { name: "Delete page 1", exact: true });
    await expect(button).toBeVisible();
    const hit = await button.evaluate((drawn) => {
      const area = getComputedStyle(drawn, "::before");
      return Math.min(parseFloat(area.width), parseFloat(area.height));
    });
    expect(hit).toBeGreaterThanOrEqual(44);
    await expect(button.locator("kbd")).toHaveCount(0);
    await button.tap();
    await expect(page.getByRole("main").getByText("This page is left out of the download")).toBeVisible();
    await expect(page.getByRole("tooltip")).toHaveCount(0);
  });

  test("each chevron and each checkbox in the find bar is a finger's size, and none takes another's place", async ({
    page,
  }) => {
    await open(page);
    await page.getByRole("button", { name: "Find", exact: true }).tap();
    await page.getByRole("textbox", { name: "Find" }).fill("March");
    const bar = page.getByRole("search", { name: "Find and replace" });
    await expect(bar.getByRole("button", { name: "Previous place" })).toBeVisible();
    // What a finger reaches is what the page hands the control at each point, not the box the control draws.
    const reach = (control: Locator) =>
      control.evaluate((drawn) => {
        const label = drawn.closest("label") ?? drawn;
        const box = label.getBoundingClientRect();
        const xs: number[] = [];
        const ys: number[] = [];
        for (let x = Math.floor(box.left) - 40; x <= box.right + 40; x++) {
          for (let y = Math.floor(box.top) - 40; y <= box.bottom + 40; y++) {
            const hit = document.elementFromPoint(x, y);
            if (hit === null || !(label === hit || label.contains(hit))) continue;
            xs.push(x);
            ys.push(y);
          }
        }
        return [Math.max(...xs) - Math.min(...xs) + 1, Math.max(...ys) - Math.min(...ys) + 1];
      });
    for (const control of [
      bar.getByRole("button", { name: "Previous place" }),
      bar.getByRole("button", { name: "Next place" }),
      bar.getByRole("checkbox", { name: "Match case" }),
      bar.getByRole("checkbox", { name: "Whole words" }),
    ]) {
      const [width, height] = await reach(control);
      expect(width).toBeGreaterThanOrEqual(44);
      expect(height).toBeGreaterThanOrEqual(44);
    }
  });

  test("a date's control in the slip shows no key, and its calendar's days are a finger's size", async ({ page }) => {
    await open(page);
    await editTheDate(page);
    await page.getByRole("button", { name: "Date" }).tap();
    const day = page.getByRole("button", { name: /March 14, 2026/ });
    await expect(day).toBeVisible();
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await expect(page.getByText(/Alt|⌥/)).toHaveCount(0);
    // A box measured through the slip's fractional translate can round a hair short.
    expect(await day.evaluate((element: HTMLElement) => element.offsetHeight)).toBeGreaterThanOrEqual(44);
  });

  test("a tap on a day the font can't write says why, and a second tap chooses it", async ({ page }) => {
    await open(page);
    const line = "Delivery begins 14 March 2026 and runs eighteen months.";
    await page.getByRole("button", { name: line }).focus();
    await page.keyboard.press("Enter");
    const field = page.getByRole("textbox", { name: `Change “${line}”` });
    await page.getByRole("button", { name: "Date" }).tap();
    const seventeenth = page.getByRole("button", { name: /March 17, 2026/ });
    await seventeenth.tap();
    await expect(page.locator("[data-slip]").getByText("no 7 in this font", { exact: true })).toBeVisible();
    await expect(field).toHaveValue(line);
    await seventeenth.tap();
    await expect(field).toHaveValue("Delivery begins 17 March 2026 and runs eighteen months.");
  });
});

test.describe("new text on a touch screen", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test("a double tap on bare paper opens new text there, and a single tap opens none", async ({ page }) => {
    await open(page);
    const shape = page.getByRole("region", { name: "Page 1" }).locator("[style*='aspect-ratio']");
    const sheet = await shape.first().boundingBox();
    if (sheet === null) throw new Error("the first page is drawn");
    const [x, y] = [sheet.x + sheet.width * 0.3, sheet.y + sheet.height * 0.6];
    await page.touchscreen.tap(x, y);
    await expect(page.getByRole("textbox", { name: "New text" })).toHaveCount(0);
    await page.touchscreen.tap(x, y);
    const field = page.getByRole("textbox", { name: "New text" });
    await expect(field).toBeFocused();
    const shown = await field.boundingBox();
    expect(Math.abs((shown?.x ?? 0) - x)).toBeLessThan(2);
  });
});

test.describe("with a mouse", () => {
  test("the bar lists the shortcuts, ? opens them, and Export carries its key", async ({ page }) => {
    await open(page);
    await expect(page.getByRole("button", { name: "Keyboard shortcuts" })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Export/ }).locator("kbd")).toBeVisible();
    await page.keyboard.press("?");
    await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
  });

  test("a date's control in the slip shows its key on hover", async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: DATED }).click();
    await page.getByRole("button", { name: "Date" }).hover();
    await expect(page.getByRole("tooltip")).toHaveText(/Alt ↓|⌥↓/);
  });
});

async function editTheDate(page: Page) {
  await page.getByRole("button", { name: DATED }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("textbox", { name: `Change “${DATED}”` })).toBeFocused();
}
