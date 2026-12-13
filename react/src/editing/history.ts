import type { Edit, Insert } from "../api/types";
import { partKey } from "./splits";

export interface Entry {
  readonly id: number;
  readonly edit: Edit;
  readonly replaces?: number;
}

export type Step = readonly Entry[];

/** Entries taken back out by their ids, as a margin note's press does: a step too, so undo brings them back in place. */
export interface Removal {
  readonly removed: readonly number[];
}

export interface History {
  readonly done: readonly (Step | Removal)[];
  readonly undone: readonly (Step | Removal)[];
  readonly next: number;
}

export type HistoryAction =
  | { kind: "add"; edits: readonly Edit[] }
  | { kind: "revise"; replaces: number; edit: Insert; folds: boolean }
  | { kind: "undo" }
  | { kind: "redo" }
  | { kind: "remove"; ids: ReadonlySet<number> };

export const EMPTY_HISTORY: History = { done: [], undone: [], next: 1 };

export function historyReducer(history: History, action: HistoryAction): History {
  switch (action.kind) {
    case "add": {
      if (action.edits.length === 0) return history;
      const step = action.edits.map((edit, index) => ({ id: history.next + index, edit }));
      return { done: [...history.done, step], undone: [], next: history.next + step.length };
    }
    case "revise": {
      const last = addedBy(history.done.at(-1));
      const folded = action.folds && last.length === 1 && last[0]?.id === action.replaces ? last[0] : undefined;
      const replaces = folded === undefined ? action.replaces : folded.replaces;
      const entry: Entry = { id: history.next, edit: action.edit, ...(replaces !== undefined && { replaces }) };
      const done = folded === undefined ? history.done : history.done.slice(0, -1);
      return { done: [...done, [entry]], undone: [], next: history.next + 1 };
    }
    case "undo": {
      const last = history.done.at(-1);
      if (last === undefined) return history;
      return { ...history, done: history.done.slice(0, -1), undone: [...history.undone, last] };
    }
    case "redo": {
      const next = history.undone.at(-1);
      if (next === undefined) return history;
      return { ...history, done: [...history.done, next], undone: history.undone.slice(0, -1) };
    }
    case "remove": {
      const removed = entriesOf(history).flatMap(({ id }) => (action.ids.has(id) ? [id] : []));
      if (removed.length === 0) return history;
      return { ...history, done: [...history.done, { removed }], undone: [] };
    }
    default:
      return action satisfies never;
  }
}

function addedBy(step: Step | Removal | undefined): Step {
  return step === undefined || "removed" in step ? [] : step;
}

export function entriesOf(history: History): Entry[] {
  const removed = new Set(history.done.flatMap((step) => ("removed" in step ? step.removed : [])));
  return history.done.flatMap(addedBy).filter((entry) => !removed.has(entry.id));
}

/** The entries `removal` takes out of `history`, in their order: what undoing it brings back. */
export function removedBy(history: History, removal: Removal): Step {
  return history.done.flatMap(addedBy).filter((entry) => removal.removed.includes(entry.id));
}

/** The spans an edit is to: one, a line's every one, each by its part's id where a split cuts it, or none. */
export function spansOf(edit: Edit): readonly string[] {
  if (edit.kind === "replace_runs") return edit.runs.map((run) => partKey(run.span_id, run.start ?? 0));
  return "span_id" in edit ? [edit.span_id] : [];
}

export function touching(history: History, spanId: string): Set<number> {
  return new Set(entriesOf(history).flatMap((entry) => (spansOf(entry.edit).includes(spanId) ? [entry.id] : [])));
}

export function deleting(history: History, page: number): Set<number> {
  const deletes = entriesOf(history).filter(({ edit }) => edit.kind === "delete_page" && edit.page === page);
  return new Set(deletes.map((entry) => entry.id));
}

export function newTextIdsOf(entries: readonly Entry[]): Map<number, number> {
  const ids = new Map<number, number>();
  for (const { id, replaces } of entries) ids.set(id, replaces === undefined ? id : (ids.get(replaces) ?? replaces));
  return ids;
}

export function versionsOf(history: History, newTextId: number): Set<number> {
  const versions = [...newTextIdsOf(entriesOf(history))].filter(([, text]) => text === newTextId);
  return new Set(versions.map(([id]) => id));
}
