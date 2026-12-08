import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ProblemError, pageImage, renderStrips, stillThere } from "../api/client";
import type { Render } from "../api/types";
import { A4, aDoc, aProblem } from "../fixtures";
import { aPageImage } from "../testing";
import { HELD_IMAGES_MOST, IMAGE_RETRY_FIRST_MS } from "./constants";
import { closeEditor, createEditor, type Editor } from "./editor";
import { askForImage } from "./images";
import { zoomBy } from "./zoom";

vi.mock(import("../api/client"), async (original) => ({
  ...(await original()),
  renderStrips: vi.fn(),
  stillThere: vi.fn(),
  pageImage: vi.fn(),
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

test("a page image that fails says why on its page, heard once for every page, and is asked for again after a wait that doubles", async () => {
  editor.near.add(0).add(1);
  await askForImage(editor, 0);
  expect(editor.store.get().images.get(0)).toEqual({ tries: 0, failed: BUSY });
  expect(editor.store.get().announcement.text).toBe(BUSY);
  const { announcement } = editor.store.get();
  await askForImage(editor, 1);
  expect(editor.store.get().images.get(1)?.failed).toBe(BUSY);
  expect(editor.store.get().announcement).toBe(announcement);

  await vi.advanceTimersByTimeAsync(IMAGE_RETRY_FIRST_MS);
  expect(editor.store.get().images.get(0)?.tries).toBe(1);
  await vi.advanceTimersByTimeAsync(IMAGE_RETRY_FIRST_MS);
  expect(editor.store.get().images.get(0)?.tries).toBe(1);
  await vi.advanceTimersByTimeAsync(IMAGE_RETRY_FIRST_MS);
  expect(editor.store.get().images.get(0)?.tries).toBe(2);
  expect(pageImage).toHaveBeenCalledTimes(6);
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
