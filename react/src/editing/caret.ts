import type { PageInfo, SpanInfo } from "../api/types";
import { lineWidthPt, type SetBy } from "./fit";

export interface Press {
  readonly atPt: number;
  readonly selects: "caret" | "word";
}

type Measure = { glyphs: Record<string, number>; span: SetBy };

/** Where along the line a press landed, on a page shown turned: the line runs down the screen at 90, right to left at 180 and up at 270. */
export function pressOf(
  span: Pick<SpanInfo, "bbox">,
  {
    pressed: [pressX, pressY],
    shown: [shownWidthPx, shownHeightPx],
    turnCw,
    selects,
  }: {
    pressed: readonly [x: number, y: number];
    shown: readonly [width: number, height: number];
    turnCw: PageInfo["turn_cw"];
    selects: Press["selects"];
  },
): Press | null {
  const alongPx = { 0: pressX, 90: pressY, 180: shownWidthPx - pressX, 270: shownHeightPx - pressY }[turnCw];
  const lengthPx = turnCw % 180 === 0 ? shownWidthPx : shownHeightPx;
  return lengthPx > 0 ? { atPt: (alongPx / lengthPx) * (span.bbox.x1 - span.bbox.x0), selects } : null;
}

export function selectionAt(text: string, press: Press, measure: Measure): [number, number] {
  if (press.selects === "word") return wordAround(text, letterAt(text, press.atPt, measure));
  const caret = caretAt(text, press.atPt, measure);
  return [caret, caret];
}

interface RunMeasure extends Measure {
  readonly startPt: number;
  readonly text: string;
}

export function selectionAcross(runs: readonly RunMeasure[], press: Press): [number, number] {
  const text = runs.map((run) => run.text).join("");
  let before = 0;
  let pressed = runs[0];
  let offset = 0;
  for (const run of runs) {
    if (run.startPt <= press.atPt) {
      pressed = run;
      before = offset;
    }
    offset += run.text.length;
  }
  if (pressed === undefined) return [0, 0];
  const atPt = press.atPt - pressed.startPt;
  if (press.selects === "word") return wordAround(text, before + letterAt(pressed.text, atPt, pressed));
  const caret = before + caretAt(pressed.text, atPt, pressed);
  return [caret, caret];
}

function caretAt(text: string, atPt: number, { glyphs, span }: Measure): number {
  let widthSoFar = 0;
  let offset = 0;
  for (const letter of text) {
    const width = lineWidthPt(span, letter, glyphs);
    if (widthSoFar + width / 2 > atPt) return offset;
    widthSoFar += width;
    offset += letter.length;
  }
  return text.length;
}

export function letterAt(text: string, atPt: number, { glyphs, span }: Measure): number {
  let widthSoFar = 0;
  let offset = 0;
  for (const letter of text) {
    widthSoFar += lineWidthPt(span, letter, glyphs);
    if (widthSoFar > atPt) return offset;
    offset += letter.length;
  }
  return text.length;
}

export function wordAround(text: string, index: number): [number, number] {
  const isWord = (letter: string | undefined) => letter !== undefined && /\S/.test(letter);
  let start = index;
  let end = index;
  while (isWord(text[start - 1])) start--;
  while (isWord(text[end])) end++;
  return [start, end];
}
