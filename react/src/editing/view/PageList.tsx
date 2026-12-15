import { useCallback, useMemo } from "react";
import { mergeRefs } from "react-aria";
import { Link } from "react-aria-components";
import { isShortcutPress, passShortcut } from "../commands";
import { goToPage, scrollToShow } from "../pageList";
import { shownNumberOf } from "../project";
import { useEditor, useEditorState } from "./context";
import { useFocusSent } from "./focusSent";
import { widestSheetOf } from "./geometry";
import styles from "./PageList.module.css";

export function PageList() {
  const order = useEditorState((state) => state.reading.order);
  const pages = useEditorState((state) => state.doc.pages);
  const widest = useMemo(() => widestSheetOf(pages), [pages]);
  const asked = useEditorState((state) => state.zoom.asked);
  const placed = { ...widest, ...(asked !== null && { "--zoom": asked }) };
  return (
    <nav aria-label="Pages" className={styles.list} style={placed} data-zoomed={asked === null ? undefined : ""}>
      <div className={styles.ticks}>
        <ol>
          {order.map((page, index) => (
            <li key={page}>
              <Tick page={page} shownNumber={index + 1} />
            </li>
          ))}
        </ol>
        <Where />
      </div>
    </nav>
  );
}

function Tick({ page, shownNumber }: { page: number; shownNumber: number }) {
  const editor = useEditor();
  const current = useEditorState((state) => shownNumberOf(state.reading.order, state.pageInView) === shownNumber);
  // The list is held under the bar, in view: the page stays where it is.
  const takeFocus = useFocusSent<HTMLAnchorElement>((to) => "tick" in to && to.tick === page, { preventScroll: true });
  const showInList = useShownInList(current);
  const ref = useMemo(() => mergeRefs<HTMLAnchorElement>(takeFocus, showInList), [takeFocus, showInList]);
  return (
    <Link
      ref={ref}
      className={styles.tick}
      aria-label={`Page ${shownNumber}`}
      aria-current={current ? "page" : undefined}
      data-page={page}
      onPressStart={passShortcut}
      onPress={(event) => {
        if (!isShortcutPress(event)) goToPage(editor, page);
      }}
    />
  );
}

function useShownInList(current: boolean) {
  return useCallback(
    (tick: HTMLElement | null) => {
      const list = tick?.closest("ol");
      if (!current || !tick || !list) return;
      // The list's own scroll, where scrollIntoView would move the document under the reader too.
      list.scrollBy(scrollToShow(tick.getBoundingClientRect(), list.getBoundingClientRect()));
    },
    [current],
  );
}

function Where() {
  const where = useEditorState(
    (state) => `${shownNumberOf(state.reading.order, state.pageInView)}/${state.reading.order.length}`,
  );
  return (
    <span className={styles.where} aria-hidden="true">
      {where}
    </span>
  );
}
