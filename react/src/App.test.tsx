import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import "./styles/tokens.css";
import "./styles/base.css";
import { userEvent } from "vitest/browser";
import { App } from "./App";
import { goTo } from "./accounts/billing";
import {
  account,
  askForLink,
  billingPortal,
  checkout,
  ProblemError,
  pageImage,
  signIn,
  signOut,
  terms,
  upload,
} from "./api/client";
import type { Render, Terms } from "./api/types";
import { animationsDone } from "./browserTesting";
import { SOMETHING_WENT_WRONG } from "./bugs";
import {
  forgetOrSayWhy,
  forgetPersisted,
  persistedDocument,
  persistFile,
  persistState,
} from "./documents/localPersistence";
import { EMPTY_HISTORY, historyReducer } from "./editing/history";
import { A4, aDoc, aFont, anAccount, aProblem, aSignedIn, aSpan, TERMS } from "./fixtures";
import { aPageImage } from "./testing";

vi.mock(import("./api/client"), async (original) => ({
  ...(await original()),
  upload: vi.fn(),
  renderStrips: vi.fn(() => new Promise<Render>(() => undefined)),
  stillThere: vi.fn(async () => true),
  pageImage: vi.fn(async () => aPageImage()),
  terms: vi.fn(async () => null),
  feedbackState: vi.fn(async () => ({ offered: false })),
  account: vi.fn(),
  askForLink: vi.fn(),
  signIn: vi.fn(),
  signOut: vi.fn(),
  checkout: vi.fn(),
  billingPortal: vi.fn(),
}));
// Leaving for Stripe's page would leave the test's own.
vi.mock(import("./accounts/billing"), async (original) => ({ ...(await original()), goTo: vi.fn() }));
vi.mock(import("./documents/localPersistence"), async (original) => {
  const module = await original();
  return { ...module, forgetOrSayWhy: vi.fn(module.forgetOrSayWhy) };
});

beforeEach(async () => {
  vi.mocked(upload).mockReset();
  vi.mocked(pageImage)
    .mockReset()
    .mockImplementation(async () => aPageImage());
  vi.mocked(terms).mockReset().mockResolvedValue(null);
  vi.mocked(account)
    .mockReset()
    .mockResolvedValue(anAccount({ offered: false }));
  vi.mocked(askForLink).mockReset();
  vi.mocked(signIn).mockReset();
  vi.mocked(signOut).mockReset();
  vi.mocked(checkout).mockReset();
  vi.mocked(billingPortal).mockReset();
  vi.mocked(goTo).mockReset();
  await forgetPersisted();
});

const PERSISTED_DOC = aDoc({
  id: "persisted",
  spans: [aSpan({ id: "a" })],
  fonts: [aFont("Times-Roman")],
});

async function persistedHere(until: number) {
  const history = historyReducer(EMPTY_HISTORY, {
    kind: "add",
    edits: [{ kind: "replace", span_id: "a", text: "is a" }],
  });
  await persistFile(new File(["%PDF-"], "contract.pdf", { type: "application/pdf" }));
  await persistState({ doc: PERSISTED_DOC, etag: null, work: { history, fonts: [] }, until });
}

// As a build before the ETag was kept saved it, in the same format: the field is simply missing.
async function withoutItsEtag() {
  const opened = indexedDB.open("squid-pdf");
  const db = await new Promise<IDBDatabase>((resolve) => (opened.onsuccess = () => resolve(opened.result)));
  const store = db.transaction("kept", "readwrite").objectStore("kept");
  const read = store.get("state");
  await new Promise((resolve) => (read.onsuccess = resolve));
  const { etag: _, ...earlier } = read.result;
  const put = store.put(earlier, "state");
  await new Promise((resolve) => (put.onsuccess = resolve));
  db.close();
}

function choose(container: HTMLElement, name: string) {
  const input = container.querySelector("input[type=file]") as HTMLInputElement;
  const files = new DataTransfer();
  files.items.add(new File(["%PDF-"], name, { type: "application/pdf" }));
  input.files = files.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

test("a bug while opening is said, and another file can be chosen", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.mocked(upload).mockRejectedValue(new TypeError("request.response is null"));
  const screen = await render(<App />);
  choose(screen.container, "contract.pdf");
  // Not the crash screen's, which would also start "Something went wrong".
  await expect.element(screen.getByText(SOMETHING_WENT_WRONG)).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Choose a PDF" })).toBeEnabled();
});

test("a document's first pages are asked for as its upload is answered, a page of pictures' quick image first, and the editor's pages take them", async () => {
  let arrive: (image: Blob) => void = () => undefined;
  const arriving = new Promise<Blob>((resolve) => (arrive = resolve));
  vi.mocked(pageImage).mockReturnValue(arriving);
  const photos = { ...A4, quick_image: true };
  const doc = aDoc({
    id: "opened",
    pages: [photos, A4, A4],
    spans: [aSpan({ id: "a" })],
    fonts: [aFont("Times-Roman")],
  });
  vi.mocked(upload).mockResolvedValueOnce(doc);
  const screen = await render(<App />);
  choose(screen.container, "contract.pdf");

  await expect.poll(() => vi.mocked(pageImage).mock.calls.map(([address]) => address)).toHaveLength(3);
  const asked = vi.mocked(pageImage).mock.calls.map(([address]) => address);
  expect(asked.map((address) => new URL(address, location.href).pathname)).toEqual([
    "/api/documents/opened/pages/0/quick",
    "/api/documents/opened/pages/0",
    "/api/documents/opened/pages/1",
  ]);
  await expect.element(screen.getByRole("region", { name: "Page 1", exact: true })).toBeVisible();
  arrive(aPageImage());
  const drawnOn = (name: string) => screen.getByRole("region", { name, exact: true }).element().querySelector("img");
  await expect
    .poll(() => ["Page 1", "Page 2"].map((name) => drawnOn(name)?.src.startsWith("blob:")))
    .toEqual([true, true]);
  expect(pageImage).toHaveBeenCalledTimes(3);
});

test("the offer to open a document again goes as the server's hour runs out, and the copy kept here with it", async () => {
  await persistedHere(Date.now() + 500);
  const screen = await render(<App />);
  await expect.element(screen.getByRole("button", { name: "Open it again" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Open it again" })).not.toBeInTheDocument();
  expect(forgetOrSayWhy).toHaveBeenCalledExactlyOnceWith("contract.pdf");
});

test("work persisted here before the ETag was kept beside it is still offered, and opens with none", async () => {
  await persistedHere(Date.now() + 60_000);
  await withoutItsEtag();
  expect(await persistedDocument()).toMatchObject({ doc: PERSISTED_DOC, etag: null });
  const screen = await render(<App />);
  await expect.element(screen.getByRole("button", { name: "Open it again" })).toBeVisible();
});

test("Delete it now forgets the document persisted here, file and all", async () => {
  await persistedHere(Date.now() + 60_000);
  const screen = await render(<App />);
  await screen.getByRole("button", { name: "Delete it now" }).click();
  await expect.element(screen.getByRole("button", { name: "Open it again" })).not.toBeInTheDocument();
  await expect.poll(() => persistedDocument()).toBeNull();
});

test("Delete it now from the keyboard sends focus on to Choose a PDF as its offer goes, never to body", async () => {
  await persistedHere(Date.now() + 60_000);
  const screen = await render(<App />);
  const deleteNow = screen.getByRole("button", { name: "Delete it now" });
  await expect.element(deleteNow).toBeVisible();
  deleteNow.element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByRole("button", { name: "Open it again" })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Choose a PDF" })).toHaveFocus();
});

function openedAt(path: string) {
  const before = window.location.pathname;
  window.history.replaceState(null, "", path);
  onTestFinished(() => window.history.replaceState(null, "", before));
}

function termsHeld() {
  let resolve: (answer: Terms | null) => void = () => undefined;
  let reject: (failure: unknown) => void = () => undefined;
  vi.mocked(terms).mockReturnValue(
    new Promise((given, refused) => {
      resolve = given;
      reject = refused;
    }),
  );
  return { resolve, reject };
}

test("the landing links the service's terms beside its code's link, where its deployment has them", async () => {
  vi.mocked(terms).mockResolvedValue(TERMS);
  const screen = await render(<App />);
  const link = screen.getByRole("link", { name: "Terms of use" });
  await expect.element(link).toHaveAttribute("href", "/terms");
  const code = screen.getByRole("link", { name: "read the code that does it" });
  expect(link.element().parentElement).toBe(code.element().parentElement);
});

test("a deployment with no terms, as a self-hosted copy, links none", async () => {
  const answer = termsHeld();
  const screen = await render(<App />);
  answer.resolve(null);
  await vi.mocked(terms).mock.results[0]?.value;
  // Drawn again inside React's act, which draws the answer first.
  await screen.rerender(<App />);
  await expect.element(screen.getByRole("link", { name: "read the code that does it" })).toBeVisible();
  await expect.element(screen.getByRole("link", { name: "Terms of use" })).not.toBeInTheDocument();
});

test("the landing settles within the layout shift budget as the terms' link comes", async () => {
  const answer = termsHeld();
  const screen = await render(<App />);
  await expect.element(screen.getByRole("button", { name: "Choose a PDF" })).toBeVisible();
  const shifts: number[] = [];
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) shifts.push((entry as PerformanceEntry & { value: number }).value);
  });
  observer.observe({ type: "layout-shift" });
  answer.resolve(TERMS);
  await expect.element(screen.getByRole("link", { name: "Terms of use" })).toBeVisible();
  await animationsDone();
  observer.disconnect();
  expect(shifts.reduce((sum, shift) => sum + shift, 0)).toBeLessThan(0.1);
});

test("the terms' own page says them: the title, when they last changed, each paragraph led in bold", async () => {
  openedAt("/terms");
  vi.mocked(terms).mockResolvedValue(TERMS);
  const screen = await render(<App />);
  await expect.element(screen.getByRole("heading", { level: 1 })).toHaveAccessibleName("Example terms");
  await expect.element(screen.getByText("Last changed 1 January 2000")).toBeVisible();
  const leads = [...screen.container.querySelectorAll("strong")].map((lead) => lead.textContent);
  expect(leads).toEqual(["First lead.", "Second lead."]);
  await expect
    .element(screen.getByRole("link", { name: "someone@example.com" }))
    .toHaveAttribute("href", "mailto:someone@example.com");
  expect(document.title).toBe("Example terms · squid-pdf");
  await expect.element(screen.getByRole("button", { name: "Choose a PDF" })).not.toBeInTheDocument();
});

test("the terms' page says why it can't read them in the status that was waiting for them, and offers Reload", async () => {
  openedAt("/terms");
  const answer = termsHeld();
  const screen = await render(<App />);
  const waiting = screen.getByRole("status");
  await expect.element(waiting).toBeInTheDocument();
  const region = waiting.element();
  answer.reject(new ProblemError(aProblem(0, "Couldn't reach the server.")));
  await expect.element(waiting).toHaveTextContent("Couldn't reach the server.");
  expect(waiting.element()).toBe(region);
  await expect.element(screen.getByRole("button", { name: "Reload" })).toBeVisible();
});

const INVITED = aSignedIn({ email: "friend@example.com" });
const LINK_SENT = "If friend@example.com is invited, a link is on its way.";

test("open to invited people only, a browser not signed in is asked to, and told where its link went", async () => {
  vi.mocked(account).mockResolvedValue(anAccount({ invite_only: true }));
  vi.mocked(askForLink).mockResolvedValue({ sentence: LINK_SENT });
  const screen = await render(<App />);
  await expect.element(screen.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect.element(screen.getByText("open to invited people for now", { exact: false })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Choose a PDF" })).not.toBeInTheDocument();
  await userEvent.fill(screen.getByRole("textbox", { name: "Email" }), "friend@example.com");
  await userEvent.click(screen.getByRole("button", { name: "Email me a link" }));
  await expect.element(screen.getByRole("status")).toHaveTextContent(LINK_SENT);
  expect(askForLink).toHaveBeenCalledExactlyOnceWith("friend@example.com");
});

test("a sign-in link's page trades its token, then is the landing, signed in, with the token gone from the address", async () => {
  openedAt("/sign-in#the-token");
  vi.mocked(signIn).mockResolvedValue(anAccount({ invite_only: true, signed_in: INVITED }));
  const screen = await render(<App />);
  await expect.element(screen.getByText("Signed in as friend@example.com")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Choose a PDF" })).toBeVisible();
  expect(signIn).toHaveBeenCalledExactlyOnceWith("the-token");
  expect(`${window.location.pathname}${window.location.hash}`).toBe("/");
});

test("Sign out on the landing signs this browser out, and the landing no longer names it, nor keeps a document", async () => {
  await persistedHere(Date.now() + 60_000);
  vi.mocked(account).mockResolvedValue(anAccount({ signed_in: INVITED }));
  vi.mocked(signOut).mockResolvedValue(anAccount());
  const screen = await render(<App />);
  await expect.element(screen.getByRole("button", { name: "Open it again" })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
  await expect.element(screen.getByText("Signed in as", { exact: false })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Open it again" })).not.toBeInTheDocument();
  await expect.poll(() => persistedDocument()).toBeNull();
  await expect.element(screen.getByRole("button", { name: "Choose a PDF" })).toHaveFocus();
  expect(signOut).toHaveBeenCalledOnce();
});

test("a file past those a browser opens without an account asks it to sign in, in the server's words, with the way back", async () => {
  const free = "You've opened the documents you can without an account. Sign in to open more.";
  vi.mocked(account).mockResolvedValue(anAccount());
  vi.mocked(upload).mockRejectedValue(new ProblemError({ ...aProblem(403, free), type: "free_documents_used" }));
  const screen = await render(<App />);
  choose(screen.container, "contract.pdf");
  await expect.element(screen.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect.element(screen.getByText(free)).toBeVisible();
  await expect.element(screen.getByRole("link", { name: "squid-pdf" })).toHaveAttribute("href", "/");
});

const MONTH_USED = "Your account has opened all 2 of this month's documents. More open at the start of next month.";
const MONTH_USED_REFUSAL = new ProblemError({ ...aProblem(403, MONTH_USED), type: "monthly_documents_used" });
const CHECKOUT_URL = "https://checkout.stripe.com/c/pay/cs_test";

test("an account past its month, where the server takes payment, goes to Stripe's checkout from the landing", async () => {
  vi.mocked(account).mockResolvedValue(anAccount({ takes_payment: true, signed_in: aSignedIn() }));
  vi.mocked(upload).mockRejectedValue(MONTH_USED_REFUSAL);
  vi.mocked(checkout).mockResolvedValue({ url: CHECKOUT_URL });
  const screen = await render(<App />);
  choose(screen.container, "contract.pdf");
  await expect.element(screen.getByRole("status")).toHaveTextContent(MONTH_USED);
  await userEvent.click(screen.getByRole("button", { name: "Pay for no limit" }));
  await expect.poll(() => vi.mocked(goTo).mock.calls).toEqual([[CHECKOUT_URL]]);
  expect(checkout).toHaveBeenCalledOnce();
});

test("signed in with a limit, the landing counts this month's documents left, until the status says they're used", async () => {
  const left = { left: 2, monthly: 3 };
  vi.mocked(account).mockResolvedValue(anAccount({ signed_in: aSignedIn({ documents_left: left }) }));
  vi.mocked(upload).mockRejectedValue(MONTH_USED_REFUSAL);
  const screen = await render(<App />);
  await expect.element(screen.getByText("2 of 3 documents left this month")).toBeVisible();
  choose(screen.container, "contract.pdf");
  await expect.element(screen.getByRole("status")).toHaveTextContent(MONTH_USED);
  await expect.element(screen.getByText("left this month", { exact: false })).not.toBeInTheDocument();
});

test("back from Stripe's checkout, the landing waits for its word, then says until when the month is paid", async () => {
  openedAt("/?billing=paid");
  const until = Date.UTC(2026, 11, 18, 12) / 1000;
  vi.mocked(account)
    .mockResolvedValueOnce(anAccount({ takes_payment: true, signed_in: aSignedIn({ has_billing: true }) }))
    .mockResolvedValueOnce(anAccount({ takes_payment: true, signed_in: aSignedIn({ has_billing: true }) }))
    .mockResolvedValue(
      anAccount({ takes_payment: true, signed_in: aSignedIn({ has_billing: true, paid_until: until }) }),
    );
  const screen = await render(<App />);
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent("Paid. Your limit lifts as soon as Stripe confirms it.");
  expect(window.location.search).toBe("");
  await expect
    .element(screen.getByRole("status"), { timeout: 10_000 })
    .toHaveTextContent("Paid: your account has no document limit until December 18.");
  await expect.element(screen.getByText("No document limit until December 18")).toBeVisible();
});

test("a paying account manages its billing from the landing, in Stripe's portal", async () => {
  const until = Date.UTC(2026, 11, 18, 12) / 1000;
  const portal = "https://billing.stripe.com/p/session/test";
  vi.mocked(account).mockResolvedValue(
    anAccount({ takes_payment: true, signed_in: aSignedIn({ has_billing: true, paid_until: until }) }),
  );
  vi.mocked(billingPortal).mockResolvedValue({ url: portal });
  const screen = await render(<App />);
  await userEvent.click(screen.getByRole("button", { name: "Manage billing" }));
  await expect.poll(() => vi.mocked(goTo).mock.calls).toEqual([[portal]]);
});
