import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ProblemError, pageImage, renderStrips, stillThere } from "../api/client";
import type { Render } from "../api/types";
import { A4, aDoc, aProblem } from "../fixtures";
import { IMAGE_RETRY_FIRST_MS } from "./constants";
import { closeEditor, createEditor, type Editor } from "./editor";
import { imageFailed } from "./images";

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
  await imageFailed(editor, 0);
  expect(editor.store.get().images.get(0)).toEqual({ tries: 0, failed: BUSY });
  expect(editor.store.get().announcement.text).toBe(BUSY);
  const { announcement } = editor.store.get();
  await imageFailed(editor, 1);
  expect(editor.store.get().images.get(1)?.failed).toBe(BUSY);
  expect(editor.store.get().announcement).toBe(announcement);

  vi.advanceTimersByTime(IMAGE_RETRY_FIRST_MS);
  expect(editor.store.get().images.get(0)?.tries).toBe(1);
  await imageFailed(editor, 0);
  vi.advanceTimersByTime(IMAGE_RETRY_FIRST_MS);
  expect(editor.store.get().images.get(0)?.tries).toBe(1);
  vi.advanceTimersByTime(IMAGE_RETRY_FIRST_MS);
  expect(editor.store.get().images.get(0)?.tries).toBe(2);
  expect(editor.store.get().announcement).toBe(announcement);
});
