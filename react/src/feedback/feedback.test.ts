import { beforeEach, expect, test, vi } from "vitest";
import { feedbackLimits, ProblemError, recentRequestIds, sendFeedback } from "../api/client";
import { aProblem } from "../fixtures";
import { feedbackSent, maxCharsOffered, maySend, offerOf } from "./feedback";

vi.mock(import("../api/client"), async (original) => ({
  ...(await original()),
  feedbackLimits: vi.fn(),
  sendFeedback: vi.fn(),
  recentRequestIds: vi.fn(() => ["0a1b", "2c3d"]),
}));
vi.stubGlobal("__SOURCE_CODE__", "https://example.com/source");

beforeEach(() => {
  vi.mocked(sendFeedback).mockReset().mockResolvedValue({ sentence: "Sent. Thank you." });
});

test("feedback is sent with the screen, the build and the last requests, and nothing else", async () => {
  const draft = { text: "A line moved.", replyTo: " " };
  expect(await feedbackSent(draft, "editor")).toEqual({ kind: "sent", sentence: "Sent. Thank you." });
  expect(sendFeedback).toHaveBeenCalledWith({
    text: "A line moved.",
    reply_to: null,
    screen: "editor",
    source_code: "https://example.com/source",
    request_ids: ["0a1b", "2c3d"],
  });
  expect(recentRequestIds).toHaveBeenCalledOnce();
  await feedbackSent({ ...draft, replyTo: "reader@example.com" }, "landing");
  expect(sendFeedback).toHaveBeenLastCalledWith(
    expect.objectContaining({ reply_to: "reader@example.com", screen: "landing" }),
  );
});

test("feedback the server refuses says why in the server's words", async () => {
  vi.mocked(sendFeedback).mockRejectedValue(new ProblemError(aProblem(503, "Your feedback couldn't be sent.")));
  expect(await feedbackSent({ text: "A line moved.", replyTo: "" }, "editor")).toEqual({
    kind: "failed",
    detail: "Your feedback couldn't be sent.",
  });
});

test("feedback is offered only where the server says how much it takes", async () => {
  vi.mocked(feedbackLimits).mockResolvedValueOnce({ max_chars: 4000 });
  expect(await maxCharsOffered()).toBe(4000);
  vi.mocked(feedbackLimits).mockResolvedValueOnce(null);
  expect(await maxCharsOffered()).toBeNull();
  vi.mocked(feedbackLimits).mockRejectedValueOnce(new ProblemError(aProblem(503)));
  expect(await maxCharsOffered()).toBeNull();
  expect(offerOf(null, "reader@example.com")).toBeNull();
  expect(offerOf(4000, "reader@example.com")).toEqual({ maxChars: 4000, replyTo: "reader@example.com" });
  expect(offerOf(4000, null)).toEqual({ maxChars: 4000, replyTo: "" });
});

test("nothing written, or one already on its way, can't be sent", () => {
  expect(maySend({ text: " \n", replyTo: "" }, { kind: "idle" })).toBe(false);
  expect(maySend({ text: "A line moved.", replyTo: "" }, { kind: "idle" })).toBe(true);
  expect(maySend({ text: "A line moved.", replyTo: "" }, { kind: "under way" })).toBe(false);
  expect(maySend({ text: "A line moved.", replyTo: "" }, { kind: "failed", detail: "said" })).toBe(true);
});
