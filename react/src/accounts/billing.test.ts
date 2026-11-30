import { expect, test, vi } from "vitest";
import { anAccount, aSignedIn } from "../fixtures";
import type { AccountAnswered } from "./account";
import { accountOncePaid, mayPay } from "./billing";

const PAID_UNTIL = Date.UTC(2026, 11, 18) / 1000;

function read(fields: Parameters<typeof aSignedIn>[0] = {}, takes_payment = true): AccountAnswered {
  return { kind: "read", state: anAccount({ takes_payment, signed_in: aSignedIn(fields) }) };
}

test("back from paying, the account is asked for again until it reads as paid, or its asks run out", async () => {
  const ask = vi
    .fn<() => Promise<AccountAnswered>>()
    .mockResolvedValueOnce(read())
    .mockResolvedValue(read({ paid_until: PAID_UNTIL }));
  expect(await accountOncePaid(ask, { asks: 5, everyMs: 0 })).toEqual(read({ paid_until: PAID_UNTIL }));
  expect(ask).toHaveBeenCalledTimes(2);
  const late = vi.fn<() => Promise<AccountAnswered>>().mockResolvedValue(read());
  expect(await accountOncePaid(late, { asks: 3, everyMs: 0 })).toEqual(read());
  expect(late).toHaveBeenCalledTimes(3);
});

test("an account may pay only where the server takes payment, and it has a limit to lift", () => {
  expect(mayPay(read())).toBe(true);
  expect(mayPay(read({}, false))).toBe(false);
  expect(mayPay(read({ is_unlimited: true }))).toBe(false);
  expect(mayPay(read({ paid_until: PAID_UNTIL }))).toBe(false);
  expect(mayPay({ kind: "read", state: anAccount({ takes_payment: true }) })).toBe(false);
});
