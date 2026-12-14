import { memo, type ReactNode, type Ref, startTransition, useCallback, useMemo, useRef, useState } from "react";
import { useFocusWithin } from "react-aria";
import type { PageInfo } from "../../api/types";
import { classes } from "../../ui/classes";
import { Trim } from "../../ui/Trim";
import { Warn } from "../../ui/Warn";
import { DOUBLE_TAP_MS, DOUBLE_TAP_REACH_PX, LAZY_MARGIN } from "../constants";
import { focusMoved } from "../editor";
import { askForImage, imageLoaded, imageUnreadable, quickImageCovered } from "../images";
import { openNewTextAt, pointOnPage } from "../newText";
import { leftOutLines } from "../notices";
import { type PageState, pageState, quickSrcShown, spanIn } from "../page";
import type { NewTextReading, SpanReading } from "../project";
import { stillShows } from "../redrawRegions";
import { shallowEqual } from "../store";
import { pageInView, zoomShown } from "../zoom";
import { SlipLayerContext, useEditor, useEditorState } from "./context";
import { DeletePage } from "./DeletePage";
import { boxOf, layerOf, printedPxOf, sheetShapeOf, sheetWidthOf, topOf, uprightOf } from "./geometry";
import { onBarePaper } from "./keys";
import { ChangeList, Margin } from "./Margin";
import { Marks } from "./Marks";
import styles from "./Page.module.css";
import { NewTextPreviews, Previews, Settles } from "./Previews";

const NO_CHANGES: readonly SpanReading[] = [];
const NO_NEW_TEXTS: readonly NewTextReading[] = [];

function useSheet(index: number, info: PageInfo, { nearPages }: { nearPages: Set<number> }) {
  const editor = useEditor();
  const [near, setNear] = useState(false);
  const [noteHeightPt, setNoteHeightPt] = useState(0);
  const ref = useCallback(
    (sheet: HTMLDivElement) => {
      // One reading can hold several entries, a page that left and came back: the last is where it is now.
      const middle = new IntersectionObserver(
        (entries) => {
          if (entries.at(-1)?.isIntersecting) pageInView(editor, index);
        },
        { rootMargin: "-50% 0px -50% 0px" },
      );
      const nearby = new IntersectionObserver(
        (entries) => {
          const isNear = entries.at(-1)?.isIntersecting ?? false;
          if (isNear) {
            nearPages.add(index);
            void askForImage(editor, index);
          } else nearPages.delete(index);
          startTransition(() => setNear(isNear));
        },
        { rootMargin: LAZY_MARGIN },
      );
      const size = new ResizeObserver(([entry]) => {
        const height = entry?.contentRect.height ?? 0;
        const hit = parseFloat(getComputedStyle(sheet).getPropertyValue("--hit")) || 0;
        setNoteHeightPt(height > 0 ? (hit / height) * info.height : 0);
        const width = entry?.contentRect.width ?? 0;
        if (index === 0 && width > 0) zoomShown(editor, width / printedPxOf(info));
      });
      nearby.observe(sheet);
      middle.observe(sheet);
      size.observe(sheet);
      return () => {
        nearby.disconnect();
        middle.disconnect();
        size.disconnect();
        nearPages.delete(index);
      };
    },
    [editor, index, info, nearPages],
  );
  return { ref, near, noteHeightPt };
}

function useGoneTo(index: number) {
  const editor = useEditor();
  const sent = useEditorState(({ focusTo }) => focusTo !== null && "goneTo" in focusTo && focusTo.goneTo === index);
  return useCallback(
    (page: HTMLElement | null) => {
      if (!sent || page === null) return;
      // Brought into view as asked, not as focus would: a page gone to shows from its top.
      page.focus({ preventScroll: true });
      page.scrollIntoView({ block: "start", inline: "nearest" });
      focusMoved(editor);
    },
    [sent, editor],
  );
}

interface Props {
  index: number;
  info: PageInfo;
  shownNumber: number;
}

export const Page = memo(function Page({ index, info, shownNumber }: Props) {
  const editor = useEditor();
  const sheet = useSheet(index, info, { nearPages: editor.near });
  const page = useEditorState((state) => pageState(state, index), shallowEqual);
  const changes = page.edits?.spans ?? NO_CHANGES;
  const newTexts = page.edits?.newTexts ?? NO_NEW_TEXTS;
  // A strip whose rows no longer hold an edit goes at once: the page beneath is right as it is.
  const strips = useMemo(
    () => page.strips?.filter((strip) => stillShows(strip, { edits: page.edits, info })),
    [page.strips, page.edits, info],
  );
  const label = `Page ${shownNumber}`;
  const [focusedIn, setFocusedIn] = useState(false);
  const [slipLayer, setSlipLayer] = useState<HTMLDivElement | null>(null);
  const { focusWithinProps } = useFocusWithin({ onFocusWithinChange: setFocusedIn });
  const sentFocus = page.focusTo !== null || page.focusNewText !== null;
  const keepMarks = sheet.near || page.typingIn !== null || focusedIn || sentFocus;
  const notes = keepMarks ? changes : NO_CHANGES;
  const newTextNotes = keepMarks ? newTexts : NO_NEW_TEXTS;
  const leftOut = useMemo(() => leftOutLines(page.notices, page.layout.lines), [page.notices, page.layout.lines]);
  const paper = useBarePaper(index, info);
  const takeFocus = useGoneTo(index);
  // Set once: a zoom's sharper image then loads over the exact one already shown, never a quick one.
  const [landed, setLanded] = useState(false);
  const quickSrc = quickSrcShown(page, landed);
  const exactLanded = (image: HTMLImageElement) => {
    imageLoaded(editor, index);
    if (page.quickSrc === null) return;
    // Once decoded: the quick image goes only when this one can cover it, so the page never blinks.
    const covers = () => {
      setLanded(true);
      quickImageCovered(editor, index);
    };
    image.decode().then(covers, covers);
  };

  return (
    <section
      {...focusWithinProps}
      ref={takeFocus}
      tabIndex={-1}
      className={styles.page}
      aria-label={label}
      style={sheetWidthOf(info)}
      data-page={index}
    >
      <DeletePage page={index} shownNumber={shownNumber} />
      <Margin
        info={info}
        changes={notes}
        newTexts={newTextNotes}
        lines={page.layout.lines}
        leftOut={leftOut}
        noteHeightPt={sheet.noteHeightPt}
        pageNumber={shownNumber}
      />
      <Sheet info={info} sheetRef={sheet.ref} paperRef={paper} slipLayerRef={setSlipLayer}>
        {sheet.near && quickSrc !== null && (
          // Under the exact image, which covers it as it lands; if it fails, that one still says why.
          <img className={styles.image} src={quickSrc} alt="" decoding="async" data-quick="" />
        )}
        {sheet.near && (
          // Decoded off the main thread, so a page coming near doesn't hold up the scroll.
          <img
            className={classes(styles.image, page.image?.failed != null && styles.missing)}
            src={page.src}
            alt=""
            decoding="async"
            onLoad={(event) => exactLanded(event.currentTarget)}
            onError={() => imageUnreadable(editor, index)}
          />
        )}
        {page.image?.failed != null && (
          <p className={styles.failed}>
            <Warn mark>{page.image.failed}</Warn>
          </p>
        )}
        {sheet.near && quickSrc === null && (
          <>
            {strips?.map((strip) => (
              <img
                key={strip.y}
                className={styles.strip}
                src={strip.src}
                alt=""
                data-strip=""
                style={topOf(strip.y, info)}
              />
            ))}
            <Settles page={page} info={info} />
            <Previews page={page} info={info} strips={strips} />
            <NewTextPreviews page={page} info={info} strips={strips} />
          </>
        )}
        {page.scrollTo !== null && <ScrollAnchor key={page.scrollTo.count} page={page} info={info} />}
        {keepMarks && (
          <SlipLayerContext.Provider value={slipLayer}>
            <Marks page={page} info={info} leftOut={leftOut} />
          </SlipLayerContext.Provider>
        )}
      </Sheet>
      <ChangeList
        changes={notes}
        newTexts={newTextNotes}
        lines={page.layout.lines}
        leftOut={leftOut}
        pageNumber={shownNumber}
      />
    </section>
  );
});

function useBarePaper(index: number, info: PageInfo) {
  const editor = useEditor();
  const lastTap = useRef<{ at: number; x: number; y: number } | null>(null);
  return useCallback(
    (layer: HTMLDivElement) => {
      let pointer = "mouse";
      const pressAt = (event: MouseEvent) =>
        pointOnPage([event.clientX, event.clientY], { shown: layer.getBoundingClientRect(), info });
      const pressed = (event: PointerEvent) => {
        pointer = event.pointerType;
      };
      const tapped = (event: PointerEvent) => {
        if (event.pointerType !== "touch" || !onBarePaper(event.target, layer)) return;
        const at = performance.now();
        const was = lastTap.current;
        const reach = was === null ? Infinity : Math.hypot(event.clientX - was.x, event.clientY - was.y);
        const twice = was !== null && at - was.at < DOUBLE_TAP_MS && reach < DOUBLE_TAP_REACH_PX;
        lastTap.current = twice ? null : { at, x: event.clientX, y: event.clientY };
        if (twice) openNewTextAt(editor, index, pressAt(event));
      };
      const doubleClicked = (event: MouseEvent) => {
        // A finger's double tap is the taps' own, above: a browser that says it as a double click too would say it twice.
        if (pointer === "touch" || !onBarePaper(event.target, layer)) return;
        openNewTextAt(editor, index, pressAt(event));
      };
      layer.addEventListener("pointerdown", pressed);
      layer.addEventListener("pointerup", tapped);
      layer.addEventListener("dblclick", doubleClicked);
      return () => {
        layer.removeEventListener("pointerdown", pressed);
        layer.removeEventListener("pointerup", tapped);
        layer.removeEventListener("dblclick", doubleClicked);
      };
    },
    [editor, index, info],
  );
}

function Sheet({
  info,
  sheetRef,
  paperRef,
  slipLayerRef,
  children,
}: {
  info: PageInfo;
  sheetRef: Ref<HTMLDivElement>;
  paperRef: Ref<HTMLDivElement>;
  slipLayerRef: Ref<HTMLDivElement>;
  children: ReactNode;
}) {
  return (
    <>
      <div ref={sheetRef} className={styles.sheet} style={sheetShapeOf(info)}>
        <div ref={paperRef} className={styles.layer} style={layerOf(info)}>
          {children}
        </div>
      </div>
      <div className={styles.slips} style={sheetShapeOf(info)}>
        <div ref={slipLayerRef} className={styles.layer} style={layerOf(uprightOf(info))} />
      </div>
      {/* The sheet clips everything inside it, so its crop marks hang off a box of their own. */}
      <Trim className={styles.trim} />
    </>
  );
}

/** Brought into view once, as it's first drawn: the page drawing again mustn't pull the view back. */
function ScrollAnchor({ page, info }: { page: PageState; info: PageInfo }) {
  const block = page.scrollTo?.block ?? "nearest";
  const bringIntoView = useCallback(
    (anchor: HTMLSpanElement | null) => {
      anchor?.scrollIntoView({ block, inline: "nearest" });
    },
    [block],
  );
  const span = page.scrollTo === null ? undefined : spanIn(page, page.scrollTo.spanId);
  if (span === undefined) return null;
  return <span className={styles.anchor} aria-hidden="true" style={boxOf(span.bbox, info)} ref={bringIntoView} />;
}
