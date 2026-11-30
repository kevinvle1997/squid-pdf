import type { FocusEvent, RefObject } from "react";
import { useFocusVisible } from "react-aria";
import { openAcross } from "../splitting";
import { finish } from "../typing";
import { useEditor } from "./context";
import { fellToNothing, spanOn } from "./keys";

/** Focus leaving ends the typing, unless it went into one of `staying` (the field's own slip, say). */
export function useLeaveTyping(...staying: RefObject<HTMLElement | null>[]): (event: FocusEvent) => void {
  const editor = useEditor();
  const { isFocusVisible } = useFocusVisible();
  return (event) => {
    const { relatedTarget } = event;
    if (relatedTarget instanceof Node && staying.some((part) => part.current?.contains(relatedTarget))) return;
    // A file picker takes the window's focus, not the field's: the typing goes on with it.
    if (!document.hasFocus()) return;
    const to = spanOn(relatedTarget);
    if (to !== null && openAcross(editor, to)) return;
    finish(editor, true, { returnFocus: fellToNothing(event), inPlace: !isFocusVisible });
  };
}
