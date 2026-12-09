import { afterEach, expect, test, vi } from "vitest";
import { aProblem } from "../fixtures";
import { lastRequestIds, terms } from "./client";

afterEach(() => {
  vi.unstubAllGlobals();
});

test("the last five request ids the server sent back are kept for feedback, a refused request's too, newest last", async () => {
  const answers = [1, 2, 3, 4, 5, 6, 7].map((n) => {
    const headers = { "content-type": n === 7 ? "application/problem+json" : "application/json" };
    const body = n === 7 ? JSON.stringify(aProblem(503)) : "null";
    return new Response(body, {
      status: n === 7 ? 503 : 200,
      headers: { ...headers, "squid-request-id": `0000000${n}` },
    });
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => answers.shift()),
  );
  for (const _ of [1, 2, 3, 4, 5, 6, 7]) await terms().catch(() => undefined);
  expect(lastRequestIds()).toEqual(["00000003", "00000004", "00000005", "00000006", "00000007"]);
});
