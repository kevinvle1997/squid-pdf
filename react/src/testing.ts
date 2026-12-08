import type { Editor } from "./editing/editor";
import { edit, finish, typeInto } from "./editing/typing";

export function typeAndKeep(editor: Editor, spanId: string, text: string): void {
  edit(editor, spanId, null);
  typeInto(editor, text);
  finish(editor, true);
}

/** A page image as the server sends one: a white pixel, which loads, so no failure or retry draws the page again. */
export function aPageImage(): Blob {
  const png = atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR42mP4DwABAQEAHLCMmQAAAABJRU5ErkJggg==");
  return new Blob([Uint8Array.from(png, (letter) => letter.charCodeAt(0))], { type: "image/png" });
}
