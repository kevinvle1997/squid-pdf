import { expect, test } from "vitest";
import { type FindOptions, matchesIn, replacedIn } from "./matching";

const ANY = { matchCase: false, wholeWords: false };
const replaced = (text: string, { find, to, ...options }: { find: string; to: string } & Partial<FindOptions>) =>
  replacedIn(text, matchesIn(text, find, { ...ANY, ...options }), to);

test("a space, quote or dash the keyboard can't type matches the one it can, and a change is spelled as the page spelled it", () => {
  const line = "Paid on 14\u00a0March to the Client\u2019s bank \u2013 in full";
  expect(replaced(line, { find: "14 March", to: "2 April" })).toBe(
    "Paid on 2\u00a0April to the Client\u2019s bank \u2013 in full",
  );
  expect(replaced(line, { find: "Client's", to: "Customer's" })).toBe(
    "Paid on 14\u00a0March to the Customer\u2019s bank \u2013 in full",
  );
  expect(replaced("from 2019\u20132020", { find: "2019-2020", to: "2020-2021" })).toBe("from 2020\u20132021");
});

test("a ligature reads as its letters and is only ever changed whole; an unseen hyphen or space doesn't stop a match", () => {
  expect(replaced("\ufb01nance", { find: "finance", to: "funds" })).toBe("funds");
  expect(matchesIn("\ufb01nance", "f", ANY)).toEqual([]);
  expect(replaced("the infor\u00admation sheet", { find: "information", to: "data" })).toBe("the data sheet");
  expect(replaced("a\u200bb", { find: "ab", to: "c" })).toBe("c");
});
