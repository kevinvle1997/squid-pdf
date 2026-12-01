import { expect, test } from "vitest";
import { aDoc, aFileNotice } from "../fixtures";
import { noticesOf, pageUrl } from "./client";

test("a page's address fills its route's parameters and asks for the scale and build", () => {
  const doc = aDoc({ id: "abc", build: "b1" });

  expect(pageUrl(doc, 2, 1.5)).toBe("/api/documents/abc/pages/2?scale=1.5&build=b1");
});

test("an export with no notices header said nothing of the file", () => {
  expect(noticesOf(null)).toEqual([]);
});

test("an export's notices are read from its header's JSON list", () => {
  const notice = aFileNotice("Its form fields were flattened.");

  expect(noticesOf(JSON.stringify([notice]))).toEqual([notice]);
});

test("a notices header that isn't a list is a bug, not an empty list", () => {
  expect(() => noticesOf('{"detail": "said"}')).toThrow("isn't a list");
});
