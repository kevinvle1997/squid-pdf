import { expect, test } from "vitest";
import { scrollToShow } from "./pageList";

const LIST = { left: 100, right: 124, top: 80, bottom: 320 };
const tickAt = (top: number) => ({ left: 100, right: 124, top, bottom: top + 24 });

test("a list scrolls no further than shows a tick whole, and nowhere while it's in sight", () => {
  expect(scrollToShow(tickAt(80), LIST)).toEqual({ left: 0, top: 0 });
  expect(scrollToShow(tickAt(296), LIST)).toEqual({ left: 0, top: 0 });
  expect(scrollToShow(tickAt(310), LIST)).toEqual({ left: 0, top: 14 });
  expect(scrollToShow(tickAt(1016), LIST)).toEqual({ left: 0, top: 720 });
  expect(scrollToShow(tickAt(-40), LIST)).toEqual({ left: 0, top: -120 });
});

test("a row of ticks scrolls sideways the same way", () => {
  const row = { left: 16, right: 536, top: 97, bottom: 121 };
  const tickAcross = (left: number) => ({ left, right: left + 24, top: 97, bottom: 121 });
  expect(scrollToShow(tickAcross(300), row)).toEqual({ left: 0, top: 0 });
  expect(scrollToShow(tickAcross(952), row)).toEqual({ left: 440, top: 0 });
  expect(scrollToShow(tickAcross(-8), row)).toEqual({ left: -24, top: 0 });
});
