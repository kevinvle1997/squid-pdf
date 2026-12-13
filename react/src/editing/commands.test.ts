import { expect, test } from "vitest";
import { commandFor, isUndoOrRedo } from "./commands";

const press = (key: string, held: { meta?: boolean; ctrl?: boolean; shift?: boolean; alt?: boolean } = {}) => ({
  key,
  metaKey: held.meta ?? false,
  ctrlKey: held.ctrl ?? false,
  shiftKey: held.shift ?? false,
  altKey: held.alt ?? false,
});

test("export works while typing, undo is the field's own, redo is Shift+Cmd+Z or Ctrl+Y, and Alt makes a press nothing", () => {
  expect(commandFor(press("s", { meta: true }), true)?.keys).toBe("mod+s");
  expect(commandFor(press("z", { meta: true }), true)).toBeUndefined();
  expect(commandFor(press("Z", { meta: true, shift: true }), false)?.keys).toBe("mod+shift+z");
  expect(commandFor(press("y", { ctrl: true }), false)?.keys).toBe("mod+y");
  expect(commandFor(press("z", { meta: true, alt: true }), false)).toBeUndefined();
  expect([press("Z", { ctrl: true, shift: true }), press("y", { ctrl: true }), press("z")].map(isUndoOrRedo)).toEqual([
    true,
    true,
    false,
  ]);
});

test("after Change all, undo and redo typed in a find field are the document's, and no other key there is", () => {
  const inFindField = { afterChangeAll: true };
  expect(commandFor(press("z", { ctrl: true }), true, inFindField)?.keys).toBe("mod+z");
  expect(commandFor(press("Z", { meta: true, shift: true }), true, inFindField)?.keys).toBe("mod+shift+z");
  expect(commandFor(press("y", { ctrl: true }), true, inFindField)?.keys).toBe("mod+y");
  expect(commandFor(press("Backspace", { ctrl: true }), true, inFindField)).toBeUndefined();
  expect(commandFor(press("?", { shift: true }), true, inFindField)).toBeUndefined();
});
