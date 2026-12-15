import type { Document } from "../api/types";
import { announcing, change, type Editor } from "./editor";
import { deleting } from "./history";
import { shownNumberOf } from "./project";
import { typingEnd } from "./typing";
import { fill } from "./words";

/** The number a page left out has once it's put back, which is what putting it back says. */
export function numberWhenBack(order: readonly number[], page: number): number {
  return shownNumberOf([...order, page], page);
}

export function leftOutSentence(
  { sentences }: Pick<Document, "sentences">,
  { order, page }: { order: readonly number[]; page: number },
): string {
  return fill(sentences.page_left_out, { page: String(numberWhenBack(order, page)) });
}

export function putBackSentence(
  { sentences }: Pick<Document, "sentences">,
  { order, page }: { order: readonly number[]; page: number },
): string {
  return fill(sentences.page_put_back, { page: String(shownNumberOf(order, page)) });
}

export function deletePage(editor: Editor, page: number): void {
  const state = editor.store.get();
  const { reading } = state;
  // A download needs a page, and a page left out has no delete of its own.
  if (reading.order.length <= 1 || reading.deleted.has(page)) return;
  const { typed, ended } = typingEnd(state, true);
  change(editor, [typed, { kind: "add", edits: [{ kind: "delete_page", page }] }], (next) => ({
    ...ended,
    announcement: announcing(leftOutSentence(next.doc, { order: next.reading.order, page })),
    focusTo: { page },
  }));
}

export function putPageBack(editor: Editor, page: number): void {
  const { history } = editor.store.get();
  change(editor, { kind: "remove", ids: deleting(history, page) }, ({ reading, doc }) => ({
    announcement: announcing(putBackSentence(doc, { order: reading.order, page })),
    focusTo: { page },
  }));
}
