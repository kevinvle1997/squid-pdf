import { type AmountValue, amountsIn } from "./amounts";

/** Under a thousand, an amount can't show how its page groups thousands: the document's other amounts do. */
export function groupedAsIn(texts: readonly string[], value: AmountValue): AmountValue {
  const { format } = value;
  if (format.group !== null || Math.abs(value.amount) >= 1000) return value;
  const grouped = texts
    .flatMap((text) => amountsIn(text))
    .map((other) => other.format)
    .filter((other) => other.group !== null && (format.decimals === 0 || other.decimal === format.decimal));
  const sameSign = grouped.find((other) => other.before === format.before && other.after === format.after);
  const like = sameSign ?? grouped[0];
  return like === undefined ? value : { ...value, format: { ...format, group: like.group, decimal: like.decimal } };
}
