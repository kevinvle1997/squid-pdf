import { beforeEach, describe, expect, test, vi } from "vitest";
import { exportPdf, ProblemError, renderStrips } from "../api/client";
import type { Render } from "../api/types";
import { A4, aDoc, aFileNotice, aProblem, aSpan, SENTENCES } from "../fixtures";
import { typeAndKeep } from "../testing";
import { createEditor, type Editor } from "./editor";
import { exportNow, splitAfter, unexported } from "./export";
import { warn } from "./notices";

vi.mock(import("../api/client"), async (original) => ({
  ...(await original()),
  renderStrips: vi.fn(),
  exportPdf: vi.fn(),
  upload: vi.fn(),
  stillThere: vi.fn(),
}));

const DOC = aDoc({ spans: [aSpan({ id: "own" })] });
const FILE = new File(["%PDF-"], "contract.pdf");

let editor: Editor;

beforeEach(() => {
  vi.mocked(renderStrips)
    .mockReset()
    .mockReturnValue(new Promise<Render>(() => undefined));
  vi.mocked(exportPdf).mockReset();
  editor = createEditor(FILE, DOC, 2);
  const link = { click: vi.fn(), download: "" };
  vi.stubGlobal("document", { createElement: () => link });
  vi.stubGlobal("URL", { createObjectURL: () => "blob:", revokeObjectURL: vi.fn() });
});

describe("export", () => {
  test("edits the server left out are said, as a warning, and so is everything else saving did otherwise", async () => {
    const tags = "Splitting the file dropped its tags, so a screen reader reads it with less structure.";
    const signed = "Every signature in this file was removed, since an edit breaks it.";
    vi.mocked(exportPdf).mockResolvedValue({
      pdf: new Blob(),
      skipped: [0],
      notices: [aFileNotice(tags), aFileNotice(signed)],
    });
    typeAndKeep(editor, "own", "now");
    await exportNow(editor);
    expect(editor.store.get().notices.export).toEqual([warn(SENTENCES.export_left_out), warn(tags), warn(signed)]);
    expect(editor.store.get().announcement.text).toBe(`${SENTENCES.export_left_out} ${tags} ${signed}`);
  });

  test("a failure is said in the server's words, a bug logged too, its edits stay unexported, and it can be tried again", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    typeAndKeep(editor, "own", "now");
    const problem = aProblem(422, "Couldn't remove it, so nothing was downloaded.");
    vi.mocked(exportPdf).mockRejectedValue(new ProblemError(problem));
    await exportNow(editor);
    expect(editor.store.get().notices.export).toEqual([warn(problem.detail)]);
    expect(logged).not.toHaveBeenCalled();
    expect(unexported(editor.store.get())).toBe(true);
    expect(editor.store.get().exporting).toBe(false);

    vi.mocked(exportPdf).mockRejectedValue(new TypeError("undefined is not a function"));
    await exportNow(editor);
    expect(editor.store.get().notices.export.map((notice) => notice.tone)).toEqual(["warn"]);
    expect(logged).toHaveBeenCalledWith(new TypeError("undefined is not a function"));
    expect(editor.store.get().exporting).toBe(false);
  });

  test("a split says once what both files say, and stops at the first file that fails", async () => {
    const tags = "The tags that tell screen readers how to read this file went with the pages left out.";
    vi.mocked(exportPdf).mockResolvedValue({ pdf: new Blob(), skipped: [], notices: [aFileNotice(tags)] });
    const twoPages = createEditor(FILE, { ...DOC, pages: [A4, A4] }, 2);
    await splitAfter(twoPages, 0);
    expect(twoPages.store.get().notices.export).toEqual([warn(tags)]);

    vi.mocked(exportPdf)
      .mockReset()
      .mockRejectedValue(new ProblemError(aProblem(503, "Try again.")));
    await splitAfter(twoPages, 0);
    expect(exportPdf).toHaveBeenCalledTimes(1);
    expect(twoPages.store.get().notices.export).toEqual([warn("Try again.")]);
  });
});
