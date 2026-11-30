import type { Editor } from "./editing/editor";
import { edit, finish, typeInto } from "./editing/typing";

export function typeAndKeep(editor: Editor, spanId: string, text: string): void {
  edit(editor, spanId, null);
  typeInto(editor, text);
  finish(editor, true);
}
