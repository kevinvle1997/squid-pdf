import { expect, type Page, type Request } from "@playwright/test";
import { open } from "./open";
import { test } from "./policy";

// The suite's API keeps no accounts, so it offers no feedback: the browser is answered here.
async function offerFeedback(page: Page): Promise<Request[]> {
  const sent: Request[] = [];
  await page.route("**/api/feedback", async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: { offered: true } });
    sent.push(route.request());
    return route.fulfill({ json: { sentence: "Sent. Thank you." } });
  });
  return sent;
}

async function sendFrom(page: Page, trigger: string) {
  await page.getByRole("button", { name: trigger, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Feedback" });
  await dialog.getByLabel("What happened, or what would help").fill("The date came out in the wrong font.");
  await dialog.getByRole("button", { name: "Send" }).click();
  await expect(dialog.getByText("Sent. Thank you.")).toBeVisible();
}

test("feedback sent from the landing and the editor carries the words and the requests, never the document", async ({
  page,
}) => {
  const sent = await offerFeedback(page);
  await page.goto("/");
  await sendFrom(page, "Feedback");
  await page.keyboard.press("Escape");
  await open(page);
  await sendFrom(page, "Feedback");
  const [fromLanding, fromEditor] = sent.map((request) => request.postDataJSON());
  expect(fromLanding).toMatchObject({ screen: "landing", reply_to: null });
  expect(fromEditor).toMatchObject({ screen: "editor", written: "The date came out in the wrong font." });
  expect(fromEditor.request_ids.length).toBeGreaterThan(0);
  expect(sent.map((request) => request.postData()).join()).not.toMatch(/sample|\.pdf|Delivery/);
});

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test("the bar's Feedback is a finger wide, and a tap opens it to send", async ({ page }) => {
    await offerFeedback(page);
    await open(page);
    const button = page.getByRole("button", { name: "Feedback", exact: true });
    const hit = await button.evaluate((drawn) => {
      const area = getComputedStyle(drawn, "::before");
      return Math.min(parseFloat(area.width), parseFloat(area.height));
    });
    expect(hit).toBeGreaterThanOrEqual(44);
    await button.tap();
    const dialog = page.getByRole("dialog", { name: "Feedback" });
    await dialog.getByLabel("What happened, or what would help").fill("A tap opened this.");
    await dialog.getByRole("button", { name: "Send" }).tap();
    await expect(dialog.getByText("Sent. Thank you.")).toBeVisible();
  });
});
