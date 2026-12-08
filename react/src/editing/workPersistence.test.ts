import { afterEach, expect, test, vi } from "vitest";
import { documentOf, stillThere } from "../api/client";
import type { Render, Sentences } from "../api/types";
import { persistState } from "../documents/localPersistence";
import { aDoc, SENTENCES } from "../fixtures";
import { closeEditor, createEditor, type Editor } from "./editor";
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
