import type { DragEvent, DragEventHandler, RefObject } from "react";
import { isFileDropItem, useDrop } from "react-aria";
import { carriesFiles } from "../dropped";
import { attachDropped } from "../fonts";
import { useEditor } from "./context";

/** A field's drop props: a font file dropped on it is the user's copy of the font under the drop, named by `fontAt`. */
export function useFontDrop<T extends HTMLElement>(
  field: RefObject<T | null>,
  fontAt: (element: T, xPx: number) => string | undefined,
) {
  const editor = useEditor();
  const { dropProps } = useDrop({
    ref: field,
    onDrop: (event) => {
      const element = field.current;
      const font = element === null ? undefined : fontAt(element, event.x);
      const dropped = event.items.filter(isFileDropItem).map((item) => item.getFile());
      if (font !== undefined) void attachDropped(editor, font, dropped);
    },
  });
  // Only files are the drop's: dragged words go into the field as they would anywhere.
  const filesOnly = (handler?: DragEventHandler<T>) => (event: DragEvent<T>) => {
    if (carriesFiles(event.dataTransfer)) handler?.(event);
  };
  return {
    ...dropProps,
    onDragEnter: filesOnly(dropProps.onDragEnter),
    onDragOver: filesOnly(dropProps.onDragOver),
    onDragLeave: filesOnly(dropProps.onDragLeave),
    onDrop: filesOnly(dropProps.onDrop),
  };
}
