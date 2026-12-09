import { expect, test } from "vitest";
import { EMPTY_DRAFT, feedbackOf, replyToShown } from "./feedback";

const SENT_FROM = { from: null, screen: "editor", build: "abc123", requestIds: ["0a1b2c3d"] } as const;

test("feedback carries the words, the screen, the build and the last requests, and nothing else", () => {
  const draft = { ...EMPTY_DRAFT, written: "The date came out in the wrong font." };
  expect(feedbackOf(draft, { ...SENT_FROM, requestIds: ["0a1b2c3d"] })).toEqual({
    written: "The date came out in the wrong font.",
    reply_to: null,
    screen: "editor",
    build: "abc123",
    request_ids: ["0a1b2c3d"],
  });
});

test("the reply address starts as the account's, and one typed, trimmed, or cleared, wins", () => {
  const from = "reader@example.com";
  expect(replyToShown(EMPTY_DRAFT, from)).toBe(from);
  expect(feedbackOf(EMPTY_DRAFT, { ...SENT_FROM, requestIds: [], from }).reply_to).toBe(from);
  const typed = { ...EMPTY_DRAFT, replyTo: "  other@example.com " };
  expect(feedbackOf(typed, { ...SENT_FROM, requestIds: [], from }).reply_to).toBe("other@example.com");
  const cleared = { ...EMPTY_DRAFT, replyTo: "" };
  expect(replyToShown(cleared, from)).toBe("");
  expect(feedbackOf(cleared, { ...SENT_FROM, requestIds: [], from }).reply_to).toBeNull();
});
