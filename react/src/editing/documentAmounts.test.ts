import { describe, expect, test } from "vitest";
import { type AmountValue, amountsIn, withAmount } from "./amounts";
import { groupedAsIn } from "./documentAmounts";

function amountIn(text: string): AmountValue {
  const [amount, ...more] = amountsIn(text);
  if (amount === undefined || more.length > 0) throw new Error(`not one amount: ${text}`);
  return amount;
}

describe("an amount under a thousand, raised past it", () => {
  test.each([
    {
      grouped: "as the document's other amounts are",
      text: "Sales tax $812.00",
      others: ["Subtotal $8,547.38"],
      to: 1012,
      as: "Sales tax $1,012.00",
    },
    {
      grouped: "as those that write their decimals as it does",
      text: "Versand 120,00 €",
      others: ["Deposit $1,000.00", "Summe 1.080,50 €"],
      to: 1120,
      as: "Versand 1.120,00 €",
    },
    {
      grouped: "as those with its own sign, where it shows no decimals to go by",
      text: "Versand 120 €",
      others: ["Deposit $1,000", "Summe 1.080,50 €"],
      to: -1120,
      as: "Versand -1.120 €",
    },
    {
      grouped: "not at all where the document shows no grouping",
      text: "Total paid $92.44",
      others: ["Tax $7.44"],
      to: 1092.44,
      as: "Total paid $1092.44",
    },
  ])("is grouped $grouped", ({ text, others, to, as }) => {
    const amount = groupedAsIn([...others, text], amountIn(text));
    expect(withAmount(text, amount, to)).toBe(as);
  });

  test("written past a thousand with no grouping stays as its page wrote it", () => {
    const text = "Total $1250.00";
    const amount = groupedAsIn(["Subtotal $8,547.38", text], amountIn(text));
    expect(withAmount(text, amount, 3200)).toBe("Total $3200.00");
  });
});
