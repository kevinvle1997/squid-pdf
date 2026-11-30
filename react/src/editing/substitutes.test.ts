import { expect, test } from "vitest";
import { aFont, aSpan } from "../fixtures";
import { drawingOf, substituteFor } from "./substitutes";

test("a line goes to the look-alike's broadest face when that leaves out fewer, and stays with the look-alike on a tie", () => {
  expect(substituteFor("Caladea Regular", "Café")).toEqual({ face: "Caladea Regular", leftOut: [] });
  expect(substituteFor("Caladea Regular", "Hi Ω")).toEqual({ face: "Noto Serif Regular", leftOut: [] });
  expect(substituteFor("Liberation Serif Bold", "AGREEMENT ✓")).toEqual({
    face: "Liberation Serif Bold",
    leftOut: ["✓"],
  });
});

test("a line its own font can't draw whole switches to the face with the letter, and one nothing has is left out", () => {
  const own = aSpan({ id: "o", text: "Hi", substitute: null });
  const font = aFont("Own", { look_alike: "Caladea Regular" });
  expect(drawingOf(own, { font, text: "Hi Ω ✓", missing: ["Ω", "✓"] })).toEqual({
    face: "Noto Serif Regular",
    switched: ["Ω"],
    leftOut: ["✓"],
  });
});
