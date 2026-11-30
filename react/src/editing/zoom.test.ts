import { expect, test } from "vitest";
import { scaleFor } from "./zoom";

test("zoomed in, pages are drawn sharp enough for it, and never blurrier than they were", () => {
  expect(scaleFor(1, { pixelRatio: 2, scale: 1 })).toBe(3);
  expect(scaleFor(2, { pixelRatio: 1, scale: 2 })).toBe(3);
  expect(scaleFor(0.5, { pixelRatio: 1, scale: 2 })).toBe(2);
  expect(scaleFor(3, { pixelRatio: 2, scale: 1 })).toBe(4);
});
