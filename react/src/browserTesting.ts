import { expect, onTestFinished, vi } from "vitest";
import { cdp } from "vitest/browser";

export function colorOf(token: string): string {
  const probe = document.body.appendChild(document.createElement("span"));
  probe.style.color = `var(${token})`;
  const color = getComputedStyle(probe).color;
  probe.remove();
  return color;
}

export async function emulateTouchScreen() {
  await cdp().send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  onTestFinished(async () => {
    await cdp().send("Emulation.setTouchEmulationEnabled", { enabled: false });
  });
  expect(matchMedia("(pointer: coarse)").matches).toBe(true);
}

export function dropFontOn(field: Element, font: File, at: { clientX?: number; clientY?: number } = {}) {
  // A file dragged from the desktop has an entry in the file system; one built here has none.
  const entry = vi.spyOn(DataTransferItem.prototype, "webkitGetAsEntry");
  entry.mockReturnValue({ isFile: true } as FileSystemEntry);
  const dropped = new DataTransfer();
  dropped.items.add(font);
  dropped.effectAllowed = "copy";
  for (const type of ["dragenter", "dragover", "drop"]) {
    field.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dropped, ...at }));
  }
  entry.mockRestore();
}

export function middleOf(box: DOMRect): { x: number; y: number } {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

export async function animationsDone(): Promise<void> {
  await Promise.all(document.getAnimations().map((animation) => animation.finished));
}

/** React Aria's, in `useHover`: how long after a touch it takes a mouse's pointerenter for that touch's leftover. */
const REACT_ARIA_TOUCH_MOUSE_MS = 500;

export async function tapAt(at: { x: number; y: number }) {
  await cdp().send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
  await cdp().send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  // Until then React Aria starts no hover anywhere on the page, so the next test's hover would do nothing.
  // Nothing on the page shows that window closing: the test waits it out once it's done.
  const mouseBackAt = performance.now() + REACT_ARIA_TOUCH_MOUSE_MS;
  onTestFinished(() => new Promise((resolve) => setTimeout(resolve, mouseBackAt - performance.now())));
}
