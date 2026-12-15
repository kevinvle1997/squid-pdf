import { expect, test } from "vitest";
import { SENTENCES } from "../fixtures";
import { fill, fillCounted, shownAs } from "./words";

test("a sentence is filled as the server says it: missing letters joined with 'or', a width to one decimal place", () => {
  const sentence = "no {chars} in this font, so the line is drawn in {font}";
  expect(fill(sentence, { chars: ["é", "ö"], font: "Liberation Serif Regular" })).toBe(
    "no é or ö in this font, so the line is drawn in Liberation Serif Regular",
  );
  expect(fill("{delta_pt} pt too long", { delta_pt: 2.25 })).toBe("2.3 pt too long");
});

test("a character is named where it draws nothing or looks like another, quoted where it's a symbol, else itself", () => {
  const shown = ["\u202f", "\u0301", "\x01", "(", "€", "I", "l", "0", "Z", "é", "\u2004"].map((character) =>
    shownAs(character, SENTENCES.characters),
  );
  expect(shown).toEqual([
    "narrow no-break space",
    "acute accent",
    "U+0001",
    "“(”",
    "“€”",
    "capital I",
    "lowercase l",
    "zero",
    "Z",
    "é",
    // The server says "three-per-em space": the browser has no table of Unicode's names.
    "U+2004",
  ]);
});

test("a count takes the form the language's rules give it, from the two English has, written as numbers are", () => {
  expect(fillCounted(SENTENCES.changed_places, 1)).toBe("Changed 1 place.");
  expect(fillCounted(SENTENCES.changed_places, 1234)).toBe("Changed 1,234 places.");
  expect(fillCounted(SENTENCES.put_back_places, 1)).toBe("Put back 1 place.");
  expect(fillCounted(SENTENCES.put_back_places, 8)).toBe("Put back 8 places.");
  const named = new Intl.PluralRules("en").resolvedOptions().pluralCategories;
  expect(named.toSorted()).toEqual(["one", "other"]);
});
