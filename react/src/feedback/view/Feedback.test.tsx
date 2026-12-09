import { beforeEach, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import "../../styles/tokens.css";
import "../../styles/base.css";
import { userEvent } from "vitest/browser";
import { ProblemError, sendFeedback } from "../../api/client";
import { aProblem } from "../../fixtures";
import { Button } from "../../ui/Button";
import type { FeedbackOffer } from "../feedback";
import { Feedback } from "./Feedback";
import { FeedbackOfferContext } from "./offer";

vi.mock(import("../../api/client"), async (original) => ({ ...(await original()), sendFeedback: vi.fn() }));

const ASKED = "What went wrong, or what would help?";
const REPLY = "Your email, if you'd like a reply";

beforeEach(() => {
  vi.mocked(sendFeedback).mockReset().mockResolvedValue({ sentence: "Sent. Thank you." });
});

function offered(offer: FeedbackOffer | null = { maxChars: 20, replyTo: "reader@example.com" }) {
  return render(
    <FeedbackOfferContext value={offer}>
      <Feedback screen="editor" placement="bottom end" offset={8}>
        <Button>Feedback</Button>
      </Feedback>
    </FeedbackOfferContext>,
  );
}

test("what's written is sent with the reply address the account has, and the list says it was", async () => {
  const screen = await offered();
  await screen.getByRole("button", { name: "Feedback" }).click();
  const text = screen.getByLabelText(ASKED);
  await expect.element(text).toHaveFocus();
  await expect.element(screen.getByLabelText(REPLY)).toHaveValue("reader@example.com");
  await expect.element(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  await text.fill("A line moved, and more than the server takes");
  await expect.element(text).toHaveValue("A line moved, and mo");
  await screen.getByRole("button", { name: "Send" }).click();
  await expect.element(screen.getByRole("status")).toHaveTextContent("Sent. Thank you.");
  expect(sendFeedback).toHaveBeenCalledWith(
    expect.objectContaining({ text: "A line moved, and mo", reply_to: "reader@example.com", screen: "editor" }),
  );
  await expect.element(text).toHaveValue("");
  await expect.element(text).toHaveFocus();
});

test("what's typed is still there after the list closes, and a failure keeps it to send again", async () => {
  vi.mocked(sendFeedback).mockRejectedValueOnce(new ProblemError(aProblem(503, "Your feedback couldn't be sent.")));
  const screen = await offered();
  await screen.getByRole("button", { name: "Feedback" }).click();
  await screen.getByLabelText(ASKED).fill("A line moved.");
  await screen.getByLabelText(REPLY).fill("");
  await userEvent.keyboard("{Escape}");
  await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Feedback" })).toHaveFocus();
  await screen.getByRole("button", { name: "Feedback" }).click();
  await expect.element(screen.getByLabelText(ASKED)).toHaveValue("A line moved.");
  await screen.getByRole("button", { name: "Send" }).click();
  await expect.element(screen.getByRole("status")).toHaveTextContent("Your feedback couldn't be sent.");
  await expect.element(screen.getByLabelText(ASKED)).toHaveValue("A line moved.");
  await screen.getByRole("button", { name: "Send" }).click();
  await expect.element(screen.getByRole("status")).toHaveTextContent("Sent. Thank you.");
  expect(sendFeedback).toHaveBeenLastCalledWith(expect.objectContaining({ text: "A line moved.", reply_to: null }));
});

test("a reply address that isn't one is caught before anything is sent", async () => {
  const screen = await offered();
  await screen.getByRole("button", { name: "Feedback" }).click();
  await screen.getByLabelText(ASKED).fill("A line moved.");
  await screen.getByLabelText(REPLY).fill("reader at example");
  await screen.getByRole("button", { name: "Send" }).click();
  await expect.element(screen.getByLabelText(REPLY)).toBeInvalid();
  expect(sendFeedback).not.toHaveBeenCalled();
});

test("where no feedback is taken, nothing offers any", async () => {
  const screen = await offered(null);
  await expect.element(screen.getByRole("button", { name: "Feedback" })).not.toBeInTheDocument();
});
