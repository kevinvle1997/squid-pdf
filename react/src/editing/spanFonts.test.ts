import { expect, test } from "vitest";
import { aFont, aSpan } from "../fixtures";
import { fontOf, fontsByObject } from "./spanFonts";

test("the font that draws a span is the one its object names, where two fonts share a name", () => {
  const fonts = fontsByObject([
    aFont("Calibri", { font_object: 5, glyphs: { a: 479 } }),
    aFont("Calibri", { font_object: 9, glyphs: { b: 525 } }),
  ]);
  expect(fontOf(fonts, aSpan({ id: "s", font: "Calibri", font_object: 9 }))?.glyphs).toEqual({ b: 525 });
});
