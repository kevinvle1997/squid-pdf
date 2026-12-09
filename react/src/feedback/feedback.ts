import { feedbackState, lastRequestIds, sendFeedback } from "../api/client";
import type { FeedbackBody } from "../api/types";
import { sentenceOf } from "../bugs";

export type Screen = FeedbackBody["screen"];

/** What App hands a screen where the server takes feedback: the account's address, if signed in. */
export interface FeedbackOffer {
  from: string | null;
}

/** `replyTo` is null until it's typed in, so it starts as the account's address, however late that's read. */
export interface Draft {
  written: string;
  replyTo: string | null;
}

export const EMPTY_DRAFT: Draft = { written: "", replyTo: null };

export type Sending =
  | { kind: "idle" }
  | { kind: "under way" }
  | { kind: "sent"; sentence: string }
  | { kind: "failed"; detail: string };

/** A failed read shows no Feedback, as a failed read of the terms shows no link to them. */
export async function feedbackOffered(): Promise<boolean> {
  try {
    return (await feedbackState()).offered;
  } catch (error) {
    sentenceOf(error);
    return false;
  }
}

export function replyToShown(draft: Draft, from: string | null): string {
  return draft.replyTo ?? from ?? "";
}

export function feedbackOf(
  draft: Draft,
  { from, screen, build, requestIds }: { from: string | null; screen: Screen; build: string; requestIds: string[] },
): FeedbackBody {
  const replyTo = replyToShown(draft, from).trim();
  return { written: draft.written, reply_to: replyTo === "" ? null : replyTo, screen, build, request_ids: requestIds };
}

export async function feedbackSent(
  draft: Draft,
  { from, screen }: { from: string | null; screen: Screen },
): Promise<Sending> {
  const feedback = feedbackOf(draft, { from, screen, build: __COMMIT__, requestIds: lastRequestIds() });
  try {
    return { kind: "sent", sentence: (await sendFeedback(feedback)).sentence };
  } catch (error) {
    return { kind: "failed", detail: sentenceOf(error) };
  }
}
