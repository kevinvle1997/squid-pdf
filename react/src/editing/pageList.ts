import type { Editor, FocusTo } from "./editor";
import type { Reading } from "./project";

export function goToPage(editor: Editor, page: number): void {
  editor.store.set({ focusTo: { goneTo: page } });
}

export function pageControlOf(reading: Pick<Reading, "order">, page: number): FocusTo {
  // The only page left can't be deleted: its button can't take focus.
  return reading.order.length > 1 ? { page } : { tick: page };
}

type Box = Pick<DOMRect, "left" | "right" | "top" | "bottom">;

const outside = (fromStart: number, fromEnd: number) => (fromStart < 0 ? fromStart : Math.max(0, fromEnd));

/** How far a list scrolls to show a tick whole: nowhere while it's in sight, so a list the reader scrolled stays put. */
export function scrollToShow(tick: Box, list: Box): { left: number; top: number } {
  return {
    left: outside(tick.left - list.left, tick.right - list.right),
    top: outside(tick.top - list.top, tick.bottom - list.bottom),
  };
}
