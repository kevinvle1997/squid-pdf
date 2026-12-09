import { expect, test, vi } from "vitest";
import { renderStrips } from "../api/client";
import type { Render } from "../api/types";
import { A4, aDoc, aFont, aSpan, halfWideGlyphs } from "../fixtures";
import { typeAndKeep } from "../testing";
import { createEditor } from "./editor";
import { inPageOrder, pageState, quickSrcShown } from "./page";

vi.mock(import("../api/client"), async (original) => ({ ...(await original()), renderStrips: vi.fn() }));

test("new text comes in Tab's order as a reader's: before the first span below its top, and after the last above it", () => {
  const at = (y: number) => aSpan({ id: `at ${y}`, bbox: { x0: 72, y0: y, x1: 200, y1: y + 12 } });
  const order = inPageOrder(
    [at(100), at(300)],
    [
      { item: "low", at: [72, 900] },
      { item: "middle", at: [72, 200] },
    ],
  );
  expect(order.map(({ span, placed }) => span?.id ?? placed)).toEqual(["at 100", "middle", "at 300", "low"]);
});

test("a page of pictures shows its quick image until its exact one lands or fails, and none once an edit is on it", () => {
  vi.mocked(renderStrips).mockReturnValue(new Promise<Render>(() => undefined));
  const photo = aSpan({ id: "caption", font: "Kept" });
  const text = aSpan({ id: "text", page: 1, font: "Kept" });
  const doc = aDoc({
    spans: [photo, text],
    pages: [{ ...A4, quick_image: true }, A4],
    fonts: [aFont("Kept", { glyphs: halfWideGlyphs("abcdefghijklmnopqrstuvwxyz ") })],
  });
  const editor = createEditor(new File(["%PDF-"], "photos.pdf"), doc, 2);
  const pageOf = (index: number) => pageState(editor.store.get(), index);
  const held = (src: string) => new Map([[0, { address: src, src }]]);
  editor.store.set({ quickImages: held("blob:quick"), heldImages: held("blob:exact") });

  expect(quickSrcShown(pageOf(0), { landedSrc: null })).toBe("blob:quick");
  expect(quickSrcShown(pageOf(0), { landedSrc: pageOf(0).src ?? null })).toBeNull();
  expect(quickSrcShown(pageOf(1), { landedSrc: null })).toBeNull();

  editor.store.set({ failedImages: new Map([[0, { tries: 1, failed: "The server is busy." }]]) });
  expect(quickSrcShown(pageOf(0), { landedSrc: null })).toBeNull();
  editor.store.set({ failedImages: new Map() });

  typeAndKeep(editor, photo.id, "a new caption");
  expect(quickSrcShown(pageOf(0), { landedSrc: null })).toBeNull();
});
