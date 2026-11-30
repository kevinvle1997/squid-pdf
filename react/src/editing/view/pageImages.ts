import { pageUrl } from "../../api/client";
import type { Document } from "../../api/types";
import { MAX_SCALE, MIN_SCALE, PX_PER_PT } from "../constants";

/** The screen's own pixels per point, within what the server draws. */
export const SCREEN_SCALE = Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.ceil(window.devicePixelRatio * PX_PER_PT)));

/** As many as a window opens on: a third would often be drawn for nobody. */
const PAGES_AHEAD = 2;

/** On their way before the editor is drawn: its own images, at the same address, then take what has arrived. */
export function askForFirstPages(doc: Document): void {
  for (const page of doc.pages.slice(0, PAGES_AHEAD).keys()) new Image().src = pageUrl(doc, page, SCREEN_SCALE);
}
