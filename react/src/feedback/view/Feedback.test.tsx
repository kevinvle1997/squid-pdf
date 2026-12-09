import { beforeEach, expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import "../../styles/tokens.css";
import "../../styles/base.css";
import { ProblemError, sendFeedback } from "../../api/client";
import { aProblem } from "../../fixtures";
import { FeedbackButton } from "./Feedback";

vi.mock(import("../../api/client"), async (original) => ({ ...(await original()), sendFeedback: vi.fn() }));

const WRITTEN = "The date on page 2 came out in the wrong font.";

beforeEach(() => {
  vi.mocked(sendFeedback).mockReset().mockResolvedValue({ sentence: "Sent. Thank you." });
});

async function opened(from: string | null = null) {
  const screen = await render(<FeedbackButton offer={{ from }} offset={12} />);
  await screen.getByRole("button", { name: "Feedback" }).click();
  await expect.element(screen.getByRole("dialog", { name: "Feedback" })).toBeVisible();
  return screen;
}

test("feedback goes from the account's address, says so in the dialog once sent, and never names the document", async () => {
  const screen = await opened("reader@example.com");
  await expect.element(screen.getByText(/never your document, its name or its text/)).toBeVisible();
  await expect.element(screen.getByLabelText("Your email, if you'd like a reply")).toHaveValue("reader@example.com");
  await screen.getByLabelText("What happened, or what would help").fill(WRITTEN);
  await screen.getByRole("button", { name: "Send" }).click();
  await expect.element(screen.getByRole("dialog").getByText("Sent. Thank you.")).toBeVisible();
  expect(vi.mocked(sendFeedback).mock.calls).toEqual([
    [{ written: WRITTEN, reply_to: "reader@example.com", screen: "editor", build: __COMMIT__, request_ids: [] }],
  ]);
  await expect.element(screen.getByLabelText("What happened, or what would help")).toHaveValue("");
});

test("closed by Escape before it's sent, it opens again with the words typed", async () => {
  const screen = await opened();
  await screen.getByLabelText("What happened, or what would help").fill(WRITTEN);
  await userEvent.keyboard("{Escape}");
  await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Feedback" }).click();
  await expect.element(screen.getByLabelText("What happened, or what would help")).toHaveValue(WRITTEN);
});

test("a reply address that isn't one stops the send, and a send that fails says why and keeps the words", async () => {
  const screen = await opened();
  await screen.getByLabelText("What happened, or what would help").fill(WRITTEN);
  await screen.getByLabelText("Your email, if you'd like a reply").fill("not an address");
  await screen.getByRole("button", { name: "Send" }).click();
  await expect.element(screen.getByRole("dialog").getByText(/is missing an '@'/)).toBeVisible();
  expect(sendFeedback).not.toHaveBeenCalled();
  await screen.getByLabelText("Your email, if you'd like a reply").fill("");
  const refused = aProblem(503, "The email couldn't be sent just now. Try again in a minute.");
  vi.mocked(sendFeedback).mockRejectedValueOnce(new ProblemError(refused));
  await screen.getByRole("button", { name: "Send" }).click();
  await expect.element(screen.getByText("The email couldn't be sent just now. Try again in a minute.")).toBeVisible();
  await expect.element(screen.getByLabelText("What happened, or what would help")).toHaveValue(WRITTEN);
  expect(vi.mocked(sendFeedback).mock.calls[0]?.[0].reply_to).toBeNull();
});
