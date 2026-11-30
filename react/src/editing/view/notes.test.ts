import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { NOTE_CLOSE_DELAY_MS } from "../constants";
import { createNotes, type Notes } from "./notes";

const markA = { isConnected: true } as Element;
const markB = { isConnected: true } as Element;

let notes: Notes;

beforeEach(() => {
  vi.useFakeTimers();
  notes = createNotes(250);
});

afterEach(() => {
  vi.useRealTimers();
});

test("a note closing as the pointer left doesn't close the one shown after it", () => {
  notes.show("a", markA, "hover");
  vi.advanceTimersByTime(250);
  notes.hideSoon("a");
  notes.show("b", markB, "hover");
  notes.hide("b");
  notes.show("a", markA, "focus");
  vi.advanceTimersByTime(NOTE_CLOSE_DELAY_MS);
  expect(notes.store.get().shown?.markId).toBe("a");
});

test("the note focus holds comes back once another mark's a hover showed closes, unless its mark is gone", () => {
  notes.show("a", markA, "focus");
  notes.show("b", markB, "hover");
  expect(notes.store.get().shown?.markId).toBe("b");
  notes.hideSoon("b");
  vi.advanceTimersByTime(NOTE_CLOSE_DELAY_MS);
  expect(notes.store.get().shown).toEqual({ markId: "a", anchor: markA, via: "focus" });

  notes = createNotes(250);
  notes.show("a", { isConnected: false } as Element, "focus");
  notes.show("b", markB, "hover");
  notes.hideSoon("b");
  vi.advanceTimersByTime(NOTE_CLOSE_DELAY_MS);
  expect(notes.store.get().shown).toBeNull();
});
