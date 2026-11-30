import { expect, test } from "vitest";
import FACE_FILES from "../../../src/squidpdf/fonts/face-files.json";
import { aFont, aSpan } from "../fixtures";
import { familyOf, previewFaceOf } from "./faces";

test("every face we ship previews in its own file, however its family names its files", () => {
  for (const face of Object.keys(FACE_FILES)) expect(familyOf(face), face).toBe(`"preview ${face}", serif`);
});

test("a span previews in the face the server draws it with: its own similar font, not its font's first span's", () => {
  const calibri = aFont("Calibri", { look_alike: "Carlito Regular" });
  const named = aSpan({ id: "named", font: "Calibri", substitute: "Carlito Regular" });
  expect(previewFaceOf(named, { font: calibri, text: named.text })).toBe("Carlito Regular");
});
