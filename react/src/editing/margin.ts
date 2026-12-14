import { NOTE_WORDS_AROUND } from "./constants";
import { type Editor, putBack } from "./editor";
import type { Line } from "./lines";
import { newTextLineOf, takeOutNewText } from "./newText";
import type { NewTextReading, SpanReading } from "./project";

export function notePlaces(lines: readonly { y0: number; y1: number }[], noteHeightPt: number): number[] {
  const byHeight = lines
    .map(({ y0, y1 }, index) => ({ index, wantPt: (y0 + y1) / 2 }))
    .sort((a, b) => a.wantPt - b.wantPt);
  const places = lines.map(() => 0);
  let lastPt = -Infinity;
  for (const { index, wantPt } of byHeight) {
    lastPt = Math.max(wantPt, lastPt + noteHeightPt);
    places[index] = lastPt;
  }
  return places;
}

function wordsKept(original: string, now: string) {
  const originalWords = [...original.matchAll(/\S+/g)];
  const nowWords = [...now.matchAll(/\S+/g)].map(([word]) => word);
  const keptAtStart = sharedCount(originalWords, nowWords, Math.min(originalWords.length, nowWords.length));
  const roomAtEnd = Math.min(originalWords.length, nowWords.length) - keptAtStart;
  const keptAtEnd = sharedCount(originalWords.toReversed(), nowWords.toReversed(), roomAtEnd);
  return { originalWords, nowWords, keptAtStart, keptAtEnd };
}

export function changedWordsIn(original: string, now: string): string {
  const { originalWords, keptAtStart, keptAtEnd } = wordsKept(original, now);
  const changed = originalWords.slice(keptAtStart, originalWords.length - keptAtEnd);
  const first = changed[0] ?? originalWords[Math.max(keptAtStart - 1, 0)];
  if (first === undefined) return original;
  const last = changed.at(-1) ?? first;
  return original.slice(first.index, last.index + last[0].length);
}

export interface Cut {
  readonly before: boolean;
  readonly after: boolean;
}

export const UNCUT: Cut = { before: false, after: false };

export function excerptsOf(original: string, now: string): { was: string; now: string; cut: Cut } {
  const { originalWords, nowWords, keptAtStart, keptAtEnd } = wordsKept(original, now);
  const from = Math.max(keptAtStart - NOTE_WORDS_AROUND, 0);
  const wasTo = Math.min(originalWords.length - keptAtEnd + NOTE_WORDS_AROUND, originalWords.length);
  const nowTo = Math.min(nowWords.length - keptAtEnd + NOTE_WORDS_AROUND, nowWords.length);
  const cut = { before: from > 0, after: wasTo < originalWords.length };
  return { was: wordsBetween(original, { from, to: wasTo }), now: wordsBetween(now, { from, to: nowTo }), cut };
}

function wordsBetween(text: string, { from, to }: { from: number; to: number }): string {
  const words = [...text.matchAll(/\S+/g)];
  const first = words[from];
  const last = words[to - 1];
  if (first === undefined || last === undefined) return text;
  return text.slice(first.index, last.index + last[0].length);
}

export function inLine(words: string, cut: Cut): string {
  return `${cut.before ? "… " : ""}${words}${cut.after ? " …" : ""}`;
}

export function insertedWordsIn(original: string, now: string): string | null {
  const { originalWords, nowWords, keptAtStart, keptAtEnd } = wordsKept(original, now);
  const tookOut = originalWords.length - keptAtStart - keptAtEnd > 0;
  const added = nowWords.slice(keptAtStart, nowWords.length - keptAtEnd);
  return tookOut || added.length === 0 ? null : added.join(" ");
}

interface NoteWords {
  readonly label: string;
  readonly struck: readonly string[];
  readonly inserted: string | null;
  readonly was: readonly string[];
  readonly now: string;
  readonly cut: Cut;
}

export function joinedRuns(runs: readonly string[]): string {
  return runs.join(" … ");
}

export function noteOf({ span, text, redacted }: SpanReading, { leftOut = false } = {}): NoteWords {
  if (redacted !== null) {
    const runs = redacted === "whole" ? [span.text] : redacted.map(({ start, end }) => span.text.slice(start, end));
    return redactedNoteOf(runs);
  }
  const original = span.text;
  const label = leftOut
    ? `Undo: “${text}” was left out, so the page stays “${original}”`
    : `Undo: “${text}” goes back to “${original}”`;
  const { was, now, cut } = excerptsOf(original, text);
  const struck = [changedWordsIn(original, text)];
  return { label, struck, inserted: insertedWordsIn(original, text), was: [was], now, cut };
}

function redactedNoteOf(runs: readonly string[]): NoteWords {
  const label = `Undo: “${joinedRuns(runs)}” is no longer redacted`;
  return { label, struck: runs, inserted: null, was: runs, now: "Redacted", cut: UNCUT };
}

function sharedCount(words: readonly RegExpExecArray[], now: readonly string[], limit: number): number {
  let count = 0;
  while (count < limit && words[count]?.[0] === now[count]) count++;
  return count;
}

function newTextNoteOf({ edit }: NewTextReading): NoteWords {
  const label = `Undo: take out “${edit.text}”`;
  return { label, struck: [], inserted: edit.text, was: [], now: edit.text, cut: UNCUT };
}

interface MarginNote {
  readonly key: string;
  readonly note: NoteWords;
  readonly leftOut: string | null; // why a render left the edit out of the page
  readonly line: { readonly y0: number; readonly y1: number };
  readonly undo: (editor: Editor) => void;
}

function lineNoteOf(line: Line, changes: readonly SpanReading[], { leftOut }: { leftOut: boolean }): NoteWords | null {
  const redacted = changes.filter((change) => change.redacted !== null).map((change) => noteOf(change));
  if (redacted.length > 0) return redactedNoteOf(redacted.flatMap((note) => note.was));
  if (!changes.some((change) => change.replaced)) return null;
  const readings = new Map(changes.map((change) => [change.span.id, change.text]));
  const original = line.spans.map((span) => span.text).join("");
  const now = line.spans.map((span) => readings.get(span.id) ?? span.text).join("");
  const [first] = line.spans;
  if (first === undefined) return null;
  const whole = { span: { ...first, text: original }, text: now, replaced: true, strategy: undefined, redacted: null };
  return noteOf(whole, { leftOut });
}

function changeNotesOf(changes: readonly SpanReading[], { lines, leftOut }: NotedIn): MarginNote[] {
  const groups = new Map<string, SpanReading[]>();
  for (const change of changes) {
    const key = lines.get(change.span.id)?.id ?? change.span.id;
    groups.set(key, [...(groups.get(key) ?? []), change]);
  }
  return [...groups].flatMap(([key, group]) => {
    const [first] = group;
    const line = lines.get(key);
    // A redaction on the line is made whatever became of the line's edit.
    const why = group.some((change) => change.redacted !== null) ? null : (leftOut.get(key) ?? null);
    const said = { leftOut: why !== null };
    const note = line === undefined ? first && noteOf(first, said) : lineNoteOf(line, group, said);
    const box = line?.bbox ?? first?.span.bbox;
    if (note === null || note === undefined || box === undefined) return [];
    return [{ key, note, leftOut: why, line: box, undo: (editor: Editor) => putBack(editor, key) }];
  });
}

interface NotedIn {
  readonly lines: ReadonlyMap<string, Line>;
  readonly leftOut: ReadonlyMap<string, string>;
}

export function marginNotesOf(
  changes: readonly SpanReading[],
  newTexts: readonly NewTextReading[],
  notedIn: NotedIn,
): MarginNote[] {
  const spans = changeNotesOf(changes, notedIn);
  const added = newTexts.map((text) => ({
    key: `new text ${text.newTextId}`,
    note: newTextNoteOf(text),
    leftOut: null,
    line: newTextLineOf(text.edit),
    undo: (editor: Editor) => takeOutNewText(editor, text.newTextId),
  }));
  return [...spans, ...added];
}
