import { describe, expect, test } from "vitest";
import { type AmountValue, amountsIn, withAmount } from "./amounts";

function amountIn(text: string): AmountValue {
  const [amount, ...more] = amountsIn(text);
  if (amount === undefined || more.length > 0) throw new Error(`not one amount: ${text}`);
  return amount;
}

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

  test("is none without a currency's sign or code, nor a range", () => {
    expect(amountsIn("1250")).toEqual([]);
    expect(amountsIn("(1,250.00)")).toEqual([]);
    expect(amountsIn("$10-$20")).toEqual([]);
    expect(amountsIn("10-20 €")).toEqual([]);
  });
});
