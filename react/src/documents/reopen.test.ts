import { beforeEach, expect, test, vi } from "vitest";
import { ProblemError, upload } from "../api/client";
import type { Document } from "../api/types";
import { aDoc, aProblem } from "../fixtures";
import { Reopener } from "./reopen";

vi.mock(import("../api/client"), async (original) => ({ ...(await original()), upload: vi.fn(), stillThere: vi.fn() }));

const problem = (status: number, detail = "said"): ProblemError => new ProblemError(aProblem(status, detail));

let reopened: Document[];
let reopener: Reopener;

beforeEach(() => {
  vi.mocked(upload)
    .mockReset()
    .mockResolvedValue(aDoc({ id: "again" }));
  reopened = [];
  reopener = new Reopener(new Blob(["%PDF-"]), aDoc({ id: "first" }), async (doc) => {
    reopened.push(doc);
    return doc;
  });
});

const gone = async (doc: Document) => {
  if (doc.id === "first") throw problem(404);
  return doc.id;
};

test("a document the server lost opens again once from this browser's file, however many find it gone, and the work runs on the copy", async () => {
  const both = await Promise.all([reopener.withDocument(gone), reopener.withDocument(gone)]);
  expect(both).toEqual(["again", "again"]);
  expect(upload).toHaveBeenCalledTimes(1);
  expect(reopened.map((doc) => doc.id)).toEqual(["again"]);
  expect(reopener.doc.id).toBe("again");
});

test("any failure but gone is the work's own and isn't tried again; one opening again is what's said", async () => {
  const work = vi.fn(async () => {
    throw problem(422);
  });
  await expect(reopener.withDocument(work)).rejects.toMatchObject({ problem: { status: 422 } });
  expect(work).toHaveBeenCalledTimes(1);
  expect(upload).not.toHaveBeenCalled();

  vi.mocked(upload).mockRejectedValue(problem(413, "too large now"));
  await expect(reopener.withDocument(gone)).rejects.toMatchObject({ problem: { detail: "too large now" } });
  expect(reopener.doc.id).toBe("first");
});
