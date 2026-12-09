import { afterEach, expect, test, vi } from "vitest";
import { ProblemError, pageImage, recentRequestIds, signOut } from "./client";

function answering(status: number, id: string): Response {
  return new Response(status === 200 ? "{}" : null, { status, headers: { "squid-request-id": id } });
}

afterEach(() => vi.unstubAllGlobals());

test("the ids kept for feedback are the last few requests that asked for work or failed, oldest first", async () => {
  const answers = [
    answering(200, "a page image that came"),
    answering(500, "a page image that failed"),
    ...["1", "2", "3", "4", "5"].map((id) => answering(200, id)),
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => answers.shift()),
  );
  await pageImage("/api/documents/a/pages/0");
  expect(recentRequestIds()).toEqual([]);
  await expect(pageImage("/api/documents/a/pages/1")).rejects.toBeInstanceOf(ProblemError);
  expect(recentRequestIds()).toEqual(["a page image that failed"]);
  for (let sent = 0; sent < 5; sent += 1) await signOut();
  expect(recentRequestIds()).toEqual(["1", "2", "3", "4", "5"]);
});
