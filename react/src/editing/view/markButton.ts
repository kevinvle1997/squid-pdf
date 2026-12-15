import { type RefAttributes, useCallback, useRef, useSyncExternalStore } from "react";
import type { ButtonProps, PressEvent } from "react-aria-components";
import type { PageInfo, SpanInfo } from "../../api/types";
import { type Press, pressOf } from "../caret";
import { isShortcutPress, onEscape, passShortcut } from "../commands";
import { DOUBLE_TAP_MS } from "../constants";
import { type FocusSpan, focusMoved } from "../editor";
import { edit } from "../typing";
import { useEditor } from "./context";
import type { Notes, Via } from "./notes";

/** A span's or a line's mark as a button: a press edits it, its note shows on hover, focus or a tap, and it takes focus sent to it. */
export function useMarkButton(
  mark: { id: string } & Pick<SpanInfo, "bbox">,
  {
    hasNote,
    focusTo,
    notes,
    noteId,
    turnCw,
  }: { hasNote: boolean; focusTo: FocusSpan | null; notes: Notes; noteId: string; turnCw: PageInfo["turn_cw"] },
): ButtonProps & RefAttributes<HTMLButtonElement> {
  const editor = useEditor();
  const described = useSyncExternalStore(notes.store.subscribe, () => notes.store.get().shown?.markId === mark.id);
  const lastTap = useRef(0);
  const takeFocus = useCallback(
    (button: HTMLButtonElement | null) => {
      if (focusTo !== null) button?.focus({ preventScroll: focusTo.inPlace });
    },
    [focusTo],
  );

  // While focus is sent here, the note stays shut: it would cover the words just typed or put back.
  const showNote = (anchor: EventTarget, via: Via) => {
    if (hasNote && focusTo === null && anchor instanceof Element) notes.show(mark.id, anchor, via);
  };

  function editAt(event: PressEvent, selects: Press["selects"]) {
    const { width, height } = event.target.getBoundingClientRect();
    notes.hide(mark.id);
    edit(editor, mark.id, pressOf(mark, { pressed: [event.x, event.y], shown: [width, height], turnCw, selects }));
  }

  function pressed(event: PressEvent) {
    if (isShortcutPress(event)) return;
    if (event.pointerType === "keyboard" || event.pointerType === "virtual") {
      notes.hide(mark.id);
      edit(editor, mark.id, null);
      return;
    }
    if (event.pointerType === "mouse") {
      editAt(event, "caret");
      return;
    }
    if (!hasNote) {
      editAt(event, "word");
      return;
    }
    const at = performance.now();
    if (at - lastTap.current < DOUBLE_TAP_MS) {
      lastTap.current = 0;
      editAt(event, "word");
      return;
    }
    lastTap.current = at;
    showNote(event.target, "tap");
    // Nothing hovers off on a touch screen, so the next press anywhere closes it.
    window.addEventListener("pointerdown", () => notes.hide(mark.id), { once: true, capture: true });
  }

  return {
    ref: takeFocus,
    "aria-describedby": described ? noteId : undefined,
    onPress: pressed,
    onPressStart: passShortcut,
    onHoverStart: (event) => showNote(event.target, "hover"),
    // Not at once: the pointer may be on its way to the note, to read it (WCAG 1.4.13, Hoverable).
    onHoverEnd: () => notes.hideSoon(mark.id),
    onFocus: (event) => showNote(event.target, "focus"),
    onBlur: () => {
      notes.hide(mark.id);
      if (focusTo !== null) focusMoved(editor);
    },
    onKeyDown: onEscape(() => notes.hide(mark.id)),
  };
}
