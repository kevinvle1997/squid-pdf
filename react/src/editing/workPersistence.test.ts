import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { documentOf, exportPdf, stillThere } from "../api/client";
import type { Render, Sentences } from "../api/types";
import { persistState } from "../documents/localPersistence";
import { aDoc, aReplace, aSpan, SENTENCES } from "../fixtures";
import { typeAndKeep } from "../testing";
import { closeEditor, createEditor, type Editor, putBack, undo } from "./editor";
import { exportNow, unexported } from "./export";
import { isWork, persistWork, readStoredAgain, restorePersisted } from "./workPersistence";

vi.mock(import("../documents/localPersistence"), async (original) => ({
  ...(await original()),
  persistFile: vi.fn(async () => undefined),
  persistState: vi.fn(async () => undefined),
}));

vi.mock(import("../api/client"), async (original) => ({
  ...(await original()),
  renderStrips: vi.fn(() => new Promise<Render>(() => undefined)),
  documentOf: vi.fn(),
  stillThere: vi.fn(async () => true),
  exportPdf: vi.fn(),
}));

const FILE = new File(["%PDF-"], "contract.pdf");
const editors: Editor[] = [];

function opened(doc = aDoc()): Editor {
  const editor = createEditor(FILE, doc, 2);
  editors.push(editor);
  return editor;
}

afterEach(() => {
  for (const editor of editors.splice(0)) closeEditor(editor);
});

test("the ETag a read came with is persisted beside it, and the editor restored from it asks after the document by it", async () => {
  // As an older build sent it, without a sentence this one reads: so it's read again.
  const { reopened: _, ...older } = SENTENCES;
  const first = opened(aDoc({ sentences: older as Sentences }));
  vi.mocked(documentOf).mockResolvedValue({ doc: aDoc(), etag: '"read"' });
  readStoredAgain(first);
  await vi.waitFor(() => expect(first.store.get().doc.sentences).toEqual(SENTENCES));

  await persistWork(first);
  const persisted = vi.mocked(persistState).mock.lastCall?.[0];
  expect(persisted?.etag).toBe('"read"');
  if (persisted === undefined || !isWork(persisted.work)) throw new Error("no work persisted");

  const restored = opened(persisted.doc);
  restorePersisted(restored, { work: persisted.work, until: persisted.until, etag: persisted.etag });
  await restored.reopener.check();
  expect(stillThere).toHaveBeenCalledWith(persisted.doc.id, '"read"');
});

test("work restored with a change put back in it still brings the change back with undo", () => {
  const doc = aDoc({ spans: [aSpan({ id: "a" }), aSpan({ id: "b" })] });
  const first = opened(doc);
  typeAndKeep(first, "a", "now a");
  typeAndKeep(first, "b", "now b");
  putBack(first, "a");
  // Cloned as IndexedDB stores it.
  const work = structuredClone({ history: first.store.get().history, fonts: [], quietFonts: [] });

  const restored = opened(doc);
  restorePersisted(restored, { work, until: Date.now() + 60_000, etag: null });
  expect(restored.store.get().reading.edits).toEqual([aReplace("b", "now b")]);
  undo(restored);
  expect(restored.store.get().reading.edits).toEqual([aReplace("a", "now a"), aReplace("b", "now b")]);
});

describe("work restored after a download", () => {
  const doc = aDoc({ spans: [aSpan({ id: "a" }), aSpan({ id: "b" })] });

  async function reopened(first: Editor): Promise<Editor> {
    await persistWork(first);
    const persisted = vi.mocked(persistState).mock.lastCall?.[0];
    if (persisted === undefined) throw new Error("no work persisted");
    // Cloned as IndexedDB stores it: whole, so what the work shares stays shared.
    const { work } = structuredClone(persisted);
    if (!isWork(work)) throw new Error("no work persisted");
    const restored = opened(doc);
    restorePersisted(restored, { work, until: persisted.until, etag: null });
    return restored;
  }

  beforeEach(() => {
    vi.mocked(exportPdf).mockResolvedValue({ pdf: new Blob(), skipped: [], notices: [] });
    const link = { click: vi.fn(), download: "" };
    vi.stubGlobal("document", { createElement: () => link });
    vi.stubGlobal("URL", { createObjectURL: () => "blob:", revokeObjectURL: vi.fn() });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("has nothing waiting to be downloaded when nothing changed since the download", async () => {
    const first = opened(doc);
    typeAndKeep(first, "a", "now a");
    await persistWork(first);
    vi.mocked(persistState).mockClear();
    await exportNow(first);
    expect(unexported(first.store.get())).toBe(false);
    await vi.waitFor(() => expect(persistState).toHaveBeenCalled());
    expect(unexported((await reopened(first)).store.get())).toBe(false);
  });

  test("has changes waiting when one was made after the download", async () => {
    const first = opened(doc);
    typeAndKeep(first, "a", "now a");
    await exportNow(first);
    typeAndKeep(first, "b", "now b");
    expect(unexported((await reopened(first)).store.get())).toBe(true);
  });

  test("has changes waiting when nothing was downloaded", async () => {
    const first = opened(doc);
    typeAndKeep(first, "a", "now a");
    expect(unexported((await reopened(first)).store.get())).toBe(true);
  });

  test("kept by an older build, which stored no downloaded edits, has changes waiting", () => {
    const first = opened(doc);
    typeAndKeep(first, "a", "now a");
    const work = structuredClone({ history: first.store.get().history, fonts: [], quietFonts: [] });
    expect(isWork(work)).toBe(true);
    const restored = opened(doc);
    restorePersisted(restored, { work, until: Date.now() + 60_000, etag: null });
    expect(unexported(restored.store.get())).toBe(true);
  });
});
