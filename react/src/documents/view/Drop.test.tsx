import type { ComponentProps } from "react";
import { expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import "../../styles/tokens.css";
import { dropFontOn, emulateTouchScreen } from "../../browserTesting";
import { aDoc } from "../../fixtures";
import { Drop } from "./Drop";

function waiting(props: Partial<ComponentProps<typeof Drop>> = {}) {
  return render(
    <Drop
      landing={{ kind: "waiting" }}
      termsHref={null}
      feedback={null}
      persisted={null}
      forgetFailed={null}
      signedInAs={null}
      documentsLeft={null}
      paidUntil={null}
      payment={null}
      goingToStripe={false}
      onPay={null}
      onManageBilling={null}
      onSignOut={vi.fn()}
      onChoose={vi.fn()}
      onReopen={vi.fn()}
      onForget={vi.fn()}
      {...props}
    />,
  );
}

test("under the sheet, the landing promises the file is deleted, and only the top heading's typed word takes a caret that blinks five times", async () => {
  const screen = await waiting();
  await expect
    .element(screen.getByRole("heading", { level: 2, name: "We delete your file an hour after you're done." }))
    .toBeVisible();
  const carets = [...document.querySelectorAll("mark")].map((mark) => getComputedStyle(mark, "::after"));
  expect(carets.map((caret) => caret.animationIterationCount)).toEqual(["5", "1"]);
});

test("on a touch screen, where a file is seldom dropped, the heading asks for one opened", async () => {
  await emulateTouchScreen();
  const screen = await waiting();
  await expect.element(screen.getByRole("heading", { level: 1 })).toHaveAccessibleName("Open a PDF here");
});

test("under the heading, the landing says click to a mouse and tap on a touch screen, where there are only taps", async () => {
  const screen = await waiting();
  const line = () => (screen.getByText(/any word to fix it/).element() as HTMLElement).innerText;
  expect(line()).toBe("Then click any word to fix it.");
  await emulateTouchScreen();
  expect(line()).toBe("Then tap any word to fix it.");
});

test("a document persisted here is offered to open again, with deleting it quiet beside that", async () => {
  const file = new File(["%PDF-"], "contract.pdf");
  const persisted = { file, doc: aDoc(), etag: null, work: null, until: Date.now() + 60_000 };
  const screen = await waiting({ persisted });
  const look = (name: string) => {
    const style = getComputedStyle(screen.getByRole("button", { name }).element());
    return { border: style.borderColor, fill: style.backgroundColor };
  };
  await expect.element(screen.getByRole("button", { name: "Delete it now" })).toBeVisible();
  expect(look("Delete it now")).toEqual({ border: "rgba(0, 0, 0, 0)", fill: "rgba(0, 0, 0, 0)" });
  expect(look("Open it again").border).not.toBe("rgba(0, 0, 0, 0)");
});

test("the promise's line links the code this page was built from", async () => {
  const screen = await waiting();
  await expect
    .element(screen.getByRole("link", { name: "read the code that does it" }))
    .toHaveAttribute("href", __SOURCE_CODE__);
  expect(__SOURCE_CODE__).toMatch(/^https:\/\/github\.com\/kevinvle1997\/squid-pdf(\/tree\/\S+)?$/);
});

test("the first Tab on the landing reaches Choose a PDF, and no drop button that does nothing is in the way", async () => {
  const screen = await waiting();
  await userEvent.tab();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Choose a PDF" }).element());
  expect(screen.getByRole("button", { name: "Drop a PDF to open it" }).elements()).toEqual([]);
});

test("a PDF dropped on the landing is the one chosen", async () => {
  const onChoose = vi.fn();
  const screen = await waiting({ onChoose });
  const file = new File(["%PDF-"], "contract.pdf", { type: "application/pdf" });
  dropFontOn(screen.getByRole("heading", { level: 1 }).element(), file);
  await vi.waitFor(() => expect(onChoose).toHaveBeenCalledWith(file));
});
