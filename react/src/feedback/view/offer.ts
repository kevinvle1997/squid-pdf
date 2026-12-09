import { createContext } from "react";
import type { FeedbackOffer } from "../feedback";

/** Null where this copy of squid-pdf takes no feedback, so nothing offers any. */
export const FeedbackOfferContext = createContext<FeedbackOffer | null>(null);
