import { isGone, pageImage, pageUrl, quickPageUrl } from "../api/client";
import { sentenceOf } from "../bugs";
import { HELD_IMAGES_MOST, IMAGE_RETRY_FIRST_MS, IMAGE_RETRY_MOST_MS } from "./constants";
import { announcing, type Editor, type EditorState } from "./editor";
import { warn } from "./notices";

export interface FailedImage {
  readonly tries: number;
  readonly failed: string | null;
}

/** A page's image as the editor holds it: the server says not to store one, so scrolling back would ask again. */
export interface HeldImage {
  readonly address: string;
  readonly src: string; // an object URL, revoked as the image is let go
}

/** Page images asked for before the editor was drawn, by address. */
export type AskedAhead = ReadonlyMap<string, Promise<Blob>>;

export function takeAskedAhead(editor: Editor, asked: AskedAhead): void {
  for (const [address, image] of asked) editor.askedAhead.set(address, image);
}

export async function askForImage(editor: Editor, page: number): Promise<void> {
  const { doc, scale, heldImages } = editor.store.get();
  const address = pageUrl(doc, page, scale);
  const heldOrOnItsWay = heldImages.get(page)?.address === address || editor.imagesOnTheirWay.has(address);
  if (heldOrOnItsWay) return;
  // First, so the server starts on it first; once a page has shown an exact image, never again.
  if (doc.pages[page]?.quick_image && !heldImages.has(page)) void askForQuickImage(editor, page);
  editor.imagesOnTheirWay.add(address);
  try {
    const image = await (editor.askedAhead.get(address) ?? pageImage(address));
    hold(editor, page, { address, image });
  } catch (error) {
    await imageFailed(editor, page, { error, docId: doc.id });
  } finally {
    editor.imagesOnTheirWay.delete(address);
    editor.askedAhead.delete(address);
  }
}

async function askForQuickImage(editor: Editor, page: number): Promise<void> {
  const { doc, scale } = editor.store.get();
  const address = quickPageUrl(doc, page, scale);
  if (editor.imagesOnTheirWay.has(address)) return;
  editor.imagesOnTheirWay.add(address);
  try {
    const image = await (editor.askedAhead.get(address) ?? pageImage(address));
    holdQuick(editor, page, { address, image });
  } catch {
    // Nothing to say: the exact image is on its way, and says why if it fails too.
  } finally {
    editor.imagesOnTheirWay.delete(address);
    editor.askedAhead.delete(address);
  }
}

export function askForNearImages(editor: Editor): void {
  for (const page of editor.near) void askForImage(editor, page);
}

export function letGoOfImages(editor: Editor): void {
  const { heldImages, quickImages } = editor.store.get();
  for (const { src } of [...heldImages.values(), ...quickImages.values()]) URL.revokeObjectURL(src);
  editor.imagesOnTheirWay.clear();
  // Kept: in development StrictMode closes the editor once before it's seen, and its pages still take them.
  editor.store.set({ heldImages: new Map(), quickImages: new Map() });
}

function hold(editor: Editor, page: number, { address, image }: { address: string; image: Blob }): void {
  const { doc, scale, heldImages } = editor.store.get();
  // Not if the editor closed since, zoomed, or read or opened its document again.
  const stillThePages = editor.imagesOnTheirWay.has(address) && address === pageUrl(doc, page, scale);
  if (!stillThePages) return;
  const held = new Map(heldImages);
  // Let go first, so the page is held anew as the last to arrive.
  letGo(held, page);
  held.set(page, { address, src: URL.createObjectURL(image) });
  editor.store.set({ heldImages: withinBound(held, editor.near) });
}

function holdQuick(editor: Editor, page: number, { address, image }: { address: string; image: Blob }): void {
  const { doc, scale, heldImages, quickImages } = editor.store.get();
  // Not if its exact one came first, or the editor closed since, zoomed, or read or opened its document again.
  const stillWanted =
    editor.imagesOnTheirWay.has(address) && address === quickPageUrl(doc, page, scale) && !heldImages.has(page);
  if (!stillWanted) return;
  const quick = new Map(quickImages);
  letGo(quick, page);
  quick.set(page, { address, src: URL.createObjectURL(image) });
  editor.store.set({ quickImages: quick });
}

/** The page's exact image is drawn over it: the quick one is let go. */
export function quickImageCovered(editor: Editor, page: number): void {
  const { quickImages } = editor.store.get();
  if (!quickImages.has(page)) return;
  const rest = new Map(quickImages);
  letGo(rest, page);
  editor.store.set({ quickImages: rest });
}

/** The longest held goes first, never one near the screen. */
function withinBound(held: Map<number, HeldImage>, near: ReadonlySet<number>): Map<number, HeldImage> {
  for (const page of held.keys()) {
    if (held.size <= HELD_IMAGES_MOST) break;
    if (near.has(page)) continue;
    letGo(held, page);
  }
  return held;
}

function letGo(held: Map<number, HeldImage>, page: number): void {
  const image = held.get(page);
  if (image !== undefined) URL.revokeObjectURL(image.src);
  held.delete(page);
}

async function imageFailed(
  editor: Editor,
  page: number,
  { error, docId }: { error: unknown; docId: string },
): Promise<void> {
  const { reopener } = editor;
  if (isGone(error)) {
    try {
      await reopener.check();
    } catch (failure) {
      const text = sentenceOf(failure);
      const { notices } = editor.store.get();
      editor.store.set({ notices: { ...notices, reopen: warn(text) }, announcement: announcing(text) });
      return;
    }
    // Opened again: the near pages are asked for at their new address as it opens.
    if (reopener.doc.id !== docId) return;
  }
  failedOnPage(editor, page, { why: sentenceOf(error) });
}

/** What the server sent doesn't draw: asked for again, after the wait all the same. */
export function imageUnreadable(editor: Editor, page: number): void {
  const { heldImages } = editor.store.get();
  if (!heldImages.has(page)) return;
  const rest = new Map(heldImages);
  letGo(rest, page);
  failedOnPage(editor, page, { why: null, also: { heldImages: rest } });
}

export function imageLoaded(editor: Editor, page: number): void {
  const { failedImages } = editor.store.get();
  if (!failedImages.has(page)) return;
  clearTimeout(editor.retries.get(page));
  editor.retries.delete(page);
  const rest = new Map(failedImages);
  rest.delete(page);
  editor.store.set({ failedImages: rest });
}

export function retryImages(editor: Editor): void {
  for (const page of editor.store.get().failedImages.keys()) askAgain(editor, page);
}

function failedOnPage(
  editor: Editor,
  page: number,
  { why, also = {} }: { why: string | null; also?: Partial<EditorState> },
): void {
  const { failedImages } = editor.store.get();
  const image = failedImages.get(page) ?? { tries: 0, failed: null };
  const elsewhere = [...failedImages].some(([other, { failed }]) => other !== page && failed === why);
  const heard = why !== null && why !== image.failed && !elsewhere;
  editor.store.set({
    failedImages: new Map(failedImages).set(page, { ...image, failed: why ?? image.failed }),
    ...(heard && { announcement: announcing(why) }),
    ...also,
  });
  clearTimeout(editor.retries.get(page));
  const wait = Math.min(IMAGE_RETRY_FIRST_MS * 2 ** image.tries, IMAGE_RETRY_MOST_MS);
  editor.retries.set(
    page,
    setTimeout(() => askAgain(editor, page), wait),
  );
}

function askAgain(editor: Editor, page: number): void {
  clearTimeout(editor.retries.get(page));
  editor.retries.delete(page);
  const { failedImages } = editor.store.get();
  const image = failedImages.get(page);
  if (image === undefined) return;
  editor.store.set({ failedImages: new Map(failedImages).set(page, { ...image, tries: image.tries + 1 }) });
  // A page far off is asked for again as it comes near.
  if (editor.near.has(page)) void askForImage(editor, page);
}
