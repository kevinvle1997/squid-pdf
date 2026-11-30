import { useCallback } from "react";
import { type FocusTo, focusMoved } from "../editor";
import { useEditor, useEditorState } from "./context";

/** The ref callback of what an action sends focus to, which takes it as it's drawn. */
export function useFocusSent<T extends HTMLElement>(
  isHere: (focusTo: FocusTo) => boolean,
  { preventScroll = false }: { preventScroll?: boolean } = {},
): (element: T | null) => void {
  const editor = useEditor();
  const sent = useEditorState((state) => state.focusTo !== null && isHere(state.focusTo));
  return useCallback(
    (element: T | null) => {
      if (!sent || element === null) return;
      element.focus({ preventScroll });
      focusMoved(editor);
    },
    [sent, preventScroll, editor],
  );
}
