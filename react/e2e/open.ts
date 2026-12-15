import { fileURLToPath } from "node:url";
import { expect, type FileChooser, type Page } from "@playwright/test";

export const SAMPLE = fileURLToPath(new URL("../../fixtures/sample.pdf", import.meta.url));

export type Upload = Parameters<FileChooser["setFiles"]>[0];

export async function choose(page: Page, file: Upload = SAMPLE) {
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Choose a PDF" }).click();
  await (await chooser).setFiles(file);
}

export async function open(page: Page, file: Upload = SAMPLE) {
  await page.goto("/");
  await choose(page, file);
  await expect(page.getByRole("region", { name: "Page 1", exact: true })).toBeVisible();
  // The bar is drawn too, so a check that something isn't in it can't pass before it is.
  await expect(page.getByRole("button", { name: /^Export/ })).toBeVisible();
}
