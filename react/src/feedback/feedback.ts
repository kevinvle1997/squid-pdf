import { feedbackLimits, recentRequestIds, sendFeedback } from "../api/client";
import type { Feedback } from "../api/types";
import { sentenceOf } from "../bugs";

export type Screen = Feedback["screen"];

/** What the server takes, and the address a reply would go to unless another is typed. */
export interface FeedbackOffer {
  maxChars: number;
  replyTo: string;
}

export interface Draft {
  text: string;
  replyTo: string;
}

export type Sending =
  | { kind: "idle" }
  | { kind: "under way" }
  | { kind: "sent"; sentence: string }
  | { kind: "failed"; detail: string };

/** None where the server offers none, or can't be asked: a button that can't send isn't shown. */
export async function maxCharsOffered(): Promise<number | null> {
  try {
    return (await feedbackLimits())?.max_chars ?? null;
  } catch (error) {
    sentenceOf(error);
    return null;
  }
}

export function offerOf(maxChars: number | null, signedInAs: string | null): FeedbackOffer | null {
  return maxChars === null ? null : { maxChars, replyTo: signedInAs ?? "" };
}

export function maySend(draft: Draft, sending: Sending): boolean {
  return draft.text.trim() !== "" && sending.kind !== "under way";
}

/** Never the document, its name or anything in it: only what's written, and which app and requests it's about. */
export async function feedbackSent(draft: Draft, screen: Screen): Promise<Sending> {
  const feedback: Feedback = {
    text: draft.text,
    reply_to: draft.replyTo.trim() === "" ? null : draft.replyTo,
    screen,
    source_code: __SOURCE_CODE__,
    request_ids: recentRequestIds(),
  };
  try {
    return { kind: "sent", sentence: (await sendFeedback(feedback)).sentence };
  } catch (error) {
    return { kind: "failed", detail: sentenceOf(error) };
  }
}
