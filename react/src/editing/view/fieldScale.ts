import { type RefObject, useCallback, useRef, useState } from "react";
import type { PageInfo } from "../../api/types";
import { fieldScaleOf } from "./geometry";

export function useFieldScale<T extends HTMLElement>(
  sizePt: number,
  info: PageInfo,
): { field: RefObject<T | null>; ref: (element: T | null) => (() => void) | undefined; scale: number } {
  const field = useRef<T>(null);
  const [scale, setScale] = useState(1);
  const ref = useCallback(
    (element: T | null) => {
      field.current = element;
      const layer = element?.offsetParent;
      if (element == null || !(layer instanceof HTMLElement)) return;
      const resized = new ResizeObserver(() => {
        const fontPx = parseFloat(getComputedStyle(element).fontSize);
        setScale(fieldScaleOf(sizePt, { pageWidthPt: info.width, shownPx: layer.clientWidth, fontPx }));
      });
      resized.observe(layer);
      return () => resized.disconnect();
    },
    [sizePt, info.width],
  );
  return { field, ref, scale };
}
