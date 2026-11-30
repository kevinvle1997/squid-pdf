import { expect, test } from "vitest";
import { aSpan } from "../fixtures";
import { inPageOrder } from "./page";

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
