import { expect, test } from "vitest";
import { isTermsPath } from "./terms";

test("the terms' page is found with a trailing slash or none, and nowhere else", () => {
  expect(["/terms", "/terms/", "/", "/termsx", "/terms/more"].map(isTermsPath)).toEqual([
    true,
    true,
    false,
    false,
    false,
  ]);
});
