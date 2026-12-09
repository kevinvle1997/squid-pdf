import { pageImage, pageUrl, quickPageUrl } from "../../api/client";
import type { Document } from "../../api/types";
import { MAX_SCALE, MIN_SCALE, PX_PER_PT } from "../constants";
import type { AskedAhead } from "../images";

/** The screen's own pixels per point, within what the server draws. */
export const SCREEN_SCALE = Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.ceil(window.devicePixelRatio * PX_PER_PT)));

/** As many as a window opens on: a third would often be drawn for nobody. */
const PAGES_AHEAD = 2;

/** On their way before the editor is drawn, at the address its pages then ask, which take them. */
export function askForFirstPages(doc: Document): AskedAhead {
  const addresses = doc.pages.slice(0, PAGES_AHEAD).flatMap((info, page) => [
    // First, so the server starts on it first.
    ...(info.quick_image ? [quickPageUrl(doc, page, SCREEN_SCALE)] : []),
    pageUrl(doc, page, SCREEN_SCALE),
  ]);
  return new Map(addresses.map((address) => [address, imageAskedAhead(address)]));
}

function imageAskedAhead(address: string): Promise<Blob> {
  const image = pageImage(address);
  // Not yet a failure to report: the page that takes it says it.
  image.catch(() => undefined);
  return image;
}
