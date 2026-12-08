import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { documentOf, ProblemError, pageImage, pageUrl, renderStrips, stillThere, upload } from "../api/client";
import type { Render, Sentences } from "../api/types";
import { A4, aDoc, aProblem, SENTENCES } from "../fixtures";
import { aPageImage } from "../testing";
import { HELD_IMAGES_MOST, IMAGE_RETRY_FIRST_MS } from "./constants";
import { closeEditor, createEditor, type Editor } from "./editor";
import { askForImage, imageUnreadable, takeAskedAhead } from "./images";
import { readStoredAgain } from "./workPersistence";
import { zoomBy } from "./zoom";

vi.mock(import("../api/client"), async (original) => ({
  ...(await original()),
  renderStrips: vi.fn(),
  stillThere: vi.fn(),
  pageImage: vi.fn(),
  documentOf: vi.fn(),
  upload: vi.fn(),
}));

const BUSY = "We can't work on files right now. Try again in a few minutes.";

let editor: Editor;

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(renderStrips).mockReturnValue(new Promise<Render>(() => undefined));
  vi.mocked(stillThere).mockReset().mockResolvedValue(true);
  vi.mocked(pageImage)
    .mockReset()
    .mockRejectedValue(new ProblemError(aProblem(503, BUSY)));
  editor = createEditor(new File(["%PDF-"], "contract.pdf"), aDoc({ pages: [A4, A4] }), 2);
});

afterEach(() => {
  closeEditor(editor);
  vi.useRealTimers();
});

test("a page image that fails says why on its page, heard once for every page, and is asked for again after a wait that doubles, its document never checked unless the server says it's gone", async () => {
  editor.near.add(0).add(1);
  await askForImage(editor, 0);
  expect(editor.store.get().failedImages.get(0)).toEqual({ tries: 0, failed: BUSY });
  expect(editor.store.get().announcement.text).toBe(BUSY);
  const { announcement } = editor.store.get();
  await askForImage(editor, 1);
  expect(editor.store.get().failedImages.get(1)?.failed).toBe(BUSY);
  expect(editor.store.get().announcement).toBe(announcement);

  await vi.advanceTimersByTimeAsync(IMAGE_RETRY_FIRST_MS);
  expect(editor.store.get().failedImages.get(0)?.tries).toBe(1);
  await vi.advanceTimersByTimeAsync(IMAGE_RETRY_FIRST_MS);
  expect(editor.store.get().failedImages.get(0)?.tries).toBe(1);
  await vi.advanceTimersByTimeAsync(IMAGE_RETRY_FIRST_MS);
  expect(editor.store.get().failedImages.get(0)?.tries).toBe(2);
  expect(pageImage).toHaveBeenCalledTimes(6);
  expect(stillThere).not.toHaveBeenCalled();
  expect(editor.store.get().announcement).toBe(announcement);
});

test("a page image is held as it arrives, so coming back to it asks nothing, and let go as the editor closes", async () => {
  vi.mocked(pageImage).mockImplementation(async () => aPageImage());
  const revoked = vi.spyOn(URL, "revokeObjectURL");
  await askForImage(editor, 0);
  await askForImage(editor, 0);
  const held = editor.store.get().heldImages.get(0);
  expect(held?.src).toMatch(/^blob:/);
  expect(pageImage).toHaveBeenCalledOnce();

  closeEditor(editor);
  expect(editor.store.get().heldImages.size).toBe(0);
  expect(revoked).toHaveBeenCalledWith(held?.src);
});

test("a page image that doesn't draw is let go, its page waits blank, with nothing said, and asks for it again after the wait", async () => {
  vi.mocked(pageImage).mockImplementation(async () => aPageImage());
  const revoked = vi.spyOn(URL, "revokeObjectURL");
  editor.near.add(0);
  await askForImage(editor, 0);
  const { heldImages, announcement } = editor.store.get();
  const held = heldImages.get(0);
  const updates = vi.fn();
  editor.store.subscribe(updates);

  imageUnreadable(editor, 0);
  expect(updates).toHaveBeenCalledOnce();
  expect(revoked).toHaveBeenCalledWith(held?.src);
  expect(editor.store.get().heldImages.has(0)).toBe(false);
  expect(editor.store.get().failedImages.get(0)).toEqual({ tries: 0, failed: null });
  expect(editor.store.get().announcement).toBe(announcement);
  await vi.advanceTimersByTimeAsync(IMAGE_RETRY_FIRST_MS);
  expect(pageImage).toHaveBeenCalledTimes(2);
  expect(editor.store.get().heldImages.get(0)?.src).toMatch(/^blob:/);
});

test("zoomed in, each near page is asked for again at its new scale, and the image it held before let go", async () => {
  vi.mocked(pageImage).mockImplementation(async () => aPageImage());
  const revoked = vi.spyOn(URL, "revokeObjectURL");
  editor.near.add(0);
  await askForImage(editor, 0);
  const before = editor.store.get().heldImages.get(0);

  zoomBy(editor, 1, { pixelRatio: 2 });
  await vi.waitFor(() => expect(editor.store.get().heldImages.get(0)).not.toBe(before));
  expect(editor.store.get().heldImages.get(0)?.address).toContain(`scale=${editor.store.get().scale}`);
  expect(editor.store.get().scale).toBeGreaterThan(2);
  expect(revoked).toHaveBeenCalledWith(before?.src);
});

test("closed once before it's seen, as StrictMode does in development, the editor's pages still take what was asked ahead", async () => {
  const { doc, scale } = editor.store.get();
  takeAskedAhead(editor, new Map([[pageUrl(doc, 0, scale), Promise.resolve(aPageImage())]]));
  closeEditor(editor);

  await askForImage(editor, 0);
  expect(editor.store.get().heldImages.get(0)?.src).toMatch(/^blob:/);
  expect(pageImage).not.toHaveBeenCalled();
});

test("past the most it holds, the editor lets go of the page image it has held longest, never one near the screen", async () => {
  vi.mocked(pageImage).mockImplementation(async () => aPageImage());
  closeEditor(editor);
  const pages = Array.from({ length: HELD_IMAGES_MOST + 2 }, () => A4);
  editor = createEditor(new File(["%PDF-"], "contract.pdf"), aDoc({ pages }), 2);
  editor.near.add(0);
  for (const page of pages.keys()) await askForImage(editor, page);
  const held = [...editor.store.get().heldImages.keys()];
  expect(held).toHaveLength(HELD_IMAGES_MOST);
  expect(held).toContain(0);
  expect(held).not.toContain(1);
  expect(held).not.toContain(2);
});

test("read again under a later build, each near page is asked for at its new address, whether held or on its way", async () => {
  let arrive: (image: Blob) => void = () => undefined;
  vi.mocked(pageImage)
    .mockResolvedValueOnce(aPageImage())
    .mockReturnValueOnce(new Promise((resolve) => (arrive = resolve)))
    .mockImplementation(async () => aPageImage());
  closeEditor(editor);
  // As an older build sent it, without a sentence this one reads: so the copy persisted here is read again.
  const { reopened: _, ...older } = SENTENCES;
  const doc = aDoc({ pages: [A4, A4], sentences: older as Sentences });
  editor = createEditor(new File(["%PDF-"], "contract.pdf"), doc, 2);
  editor.near.add(0).add(1);
  await askForImage(editor, 0);
  const onItsWay = askForImage(editor, 1);
  vi.mocked(documentOf).mockResolvedValue({ doc: aDoc({ pages: [A4, A4], build: "a later build" }), etag: null });

  readStoredAgain(editor);
  await vi.waitFor(() => expect(editor.store.get().doc.build).toBe("a later build"));
  arrive(aPageImage());
  await onItsWay;
  await vi.waitFor(() =>
    expect([0, 1].map((page) => editor.store.get().heldImages.get(page)?.address)).toEqual([
      expect.stringContaining("build=a+later+build"),
      expect.stringContaining("build=a+later+build"),
    ]),
  );
});

test("a page image the server says is gone, of a document really gone, opens it again and holds each near page under its new id", async () => {
  vi.mocked(pageImage)
    .mockRejectedValueOnce(new ProblemError(aProblem(404, "Gone")))
    .mockRejectedValueOnce(new ProblemError(aProblem(404, "Gone")))
    .mockImplementation(async () => aPageImage());
  vi.mocked(stillThere).mockResolvedValue(false);
  vi.mocked(upload).mockResolvedValue(aDoc({ id: "again", pages: [A4, A4] }));
  editor.near.add(0).add(1);

  await Promise.all([askForImage(editor, 0), askForImage(editor, 1)]);
  await vi.waitFor(() =>
    expect([0, 1].map((page) => editor.store.get().heldImages.get(page)?.address)).toEqual([
      expect.stringContaining("/api/documents/again/pages/0"),
      expect.stringContaining("/api/documents/again/pages/1"),
    ]),
  );
  expect(upload).toHaveBeenCalledOnce();
  expect(editor.store.get().failedImages.size).toBe(0);
});
