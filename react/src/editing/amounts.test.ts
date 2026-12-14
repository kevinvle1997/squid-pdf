import { describe, expect, test } from "vitest";
import { type AmountValue, amountsIn, asReaderWrites, withAmount } from "./amounts";

function amountIn(text: string): AmountValue {
  const [amount, ...more] = amountsIn(text);
  if (amount === undefined || more.length > 0) throw new Error(`not one amount: ${text}`);
  return amount;
}

describe("an amount typed into its editor", () => {
  const value = amountIn("1.250,00 €");

  test.each([
    { typed: "1.350,00", locale: "en-US", as: "1350" },
    { typed: "1350,05", locale: "en-US", as: "1350.05" },
    { typed: "1 350,00 €", locale: "en-US", as: "1350" },
    { typed: "1.350.000,00", locale: "en-US", as: "1350000" },
    { typed: "-1.350,50", locale: "en-US", as: "-1350.5" },
    { typed: "9000.50", locale: "de-DE", as: "9000,5" },
    { typed: "9,000.50", locale: "de-DE", as: "9000,5" },
    { typed: "9000,50", locale: "en-GB", as: "9000.5" },
  ])("in marks $locale writes no number with is put in its own: $typed", ({ typed, locale, as }) => {
    expect(asReaderWrites(typed, { value, locale })).toBe(as);
  });

  test.each([
    { typed: "980.5", locale: "en-US" },
    { typed: "€1,350.00", locale: "en-US" },
    { typed: "1.350", locale: "en-US" },
    { typed: "9.000,50", locale: "de-DE" },
    { typed: "1 350,5", locale: "fr-FR" },
    { typed: "1’350.50", locale: "de-CH" },
    { typed: "1.35.00,5", locale: "en-US" },
    { typed: "", locale: "en-US" },
  ])("as $locale writes a number, or as nobody does, is left to the number field: $typed", ({ typed, locale }) => {
    expect(asReaderWrites(typed, { value, locale })).toBeUndefined();
  });
});

describe("an amount", () => {
  test.each([
    { keeping: "its separators and its sign's place", text: "1.250,00 €", read: 1250, to: 980.5, as: "980,50 €" },
    {
      keeping: "its no-break spaces",
      text: "1\u00a0250,00\u00a0€",
      read: 1250,
      to: 32500.75,
      as: "32\u00a0500,75\u00a0€",
    },
    {
      keeping: "its brackets, a negative",
      text: "Balance ($1,250.00)",
      read: -1250,
      to: -2400,
      as: "Balance ($2,400.00)",
    },
    { keeping: "India's grouping", text: "₹1,25,000.00", read: 125000, to: 1234567.5, as: "₹12,34,567.50" },
    { keeping: "a currency's three decimals", text: "KWD 1.250", read: 1.25, to: 2, as: "KWD 2.000" },
  ])("reads whole and is written back keeping $keeping", ({ text, read, to, as }) => {
    const amount = amountIn(text);
    expect(amount.amount).toBe(read);
    expect(withAmount(text, amount, to)).toBe(as);
  });

  test("written without cents keeps none for a whole amount, and takes its currency's for one that has them", () => {
    const text = "Round figure: $1,234";
    expect(withAmount(text, amountIn(text), 2345)).toBe("Round figure: $2,345");
    expect(withAmount(text, amountIn(text), 2345.67)).toBe("Round figure: $2,345.67");
    expect(withAmount("1.234 €", amountIn("1.234 €"), 5.5)).toBe("5,50 €");
    expect(withAmount("KWD 5", amountIn("KWD 5"), 5.5)).toBe("KWD 5.500");
  });

  test("in a currency with no cents is written with the decimals it's given, and with none when whole", () => {
    expect(withAmount("¥12,000", amountIn("¥12,000"), 13500)).toBe("¥13,500");
    expect(withAmount("¥12,000", amountIn("¥12,000"), 13500.5)).toBe("¥13,500.5");
  });

  test("is none without a currency's sign or code, nor a range", () => {
    expect(amountsIn("1250")).toEqual([]);
    expect(amountsIn("(1,250.00)")).toEqual([]);
    expect(amountsIn("$10-$20")).toEqual([]);
    expect(amountsIn("10-20 €")).toEqual([]);
  });

  test("is none where a unit's letter makes its number another, and one still before a sentence's full stop", () => {
    expect(amountsIn("Cut spend by 31% ($1.2M a year)")).toEqual([]);
    expect(amountsIn("$2.5k")).toEqual([]);
    expect(amountsIn("USD 3,5B")).toEqual([]);
    expect(amountIn("We paid $1,234.56.").amount).toBe(1234.56);
    expect(amountIn("At $12.50, it sold.").amount).toBe(12.5);
  });
});
