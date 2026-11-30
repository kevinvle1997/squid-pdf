// Files are stored as bytes: Safari's private windows, as WebKit's tests run, won't store a Blob.
import type { Document } from "../api/types";
import { sentenceOf } from "../bugs";

export interface Persisted<Work> {
  readonly file: File;
  readonly doc: Document;
  readonly work: Work;
  readonly until: number;
}

export type PersistedWork<Work> = Pick<Persisted<Work>, "work" | "until">;

// Renaming one loses every user's saved work.
const DATABASE = "squid-pdf";
const STORE = "kept";
const FILE = "file";
const STATE = "state";
// Raised whenever a saved shape changes: what an older build saved is then dropped, never misread.
const FORMAT = 2;

let connection: Promise<IDBDatabase> | undefined;

function database(): Promise<IDBDatabase> {
  connection ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return connection;
}

async function inStore<T>(mode: IDBTransactionMode, use: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const transaction = (await database()).transaction(STORE, mode);
  const request = use(transaction.objectStore(STORE));
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve(request.result);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

interface PersistedFile {
  readonly bytes: ArrayBuffer;
  readonly name: string;
  readonly type: string;
  readonly lastModified: number;
}

export async function persistFile(file: File): Promise<void> {
  // Read before the transaction: one waiting on anything else commits empty.
  const persistedFile: PersistedFile = {
    bytes: await file.arrayBuffer(),
    name: file.name,
    type: file.type,
    lastModified: file.lastModified,
  };
  await inStore("readwrite", (store) => {
    store.delete(STATE);
    return store.put(persistedFile, FILE);
  });
}

export async function persistState<Work>(state: Omit<Persisted<Work>, "file">): Promise<void> {
  await inStore("readwrite", (store) => store.put({ ...state, format: FORMAT }, STATE));
}

export async function persistedDocument(): Promise<Persisted<unknown> | null> {
  const persistedFile = await inStore("readonly", (store) => store.get(FILE));
  const state = await inStore("readonly", (store) => store.get(STATE));
  const whole = persistedFile?.bytes instanceof ArrayBuffer && state?.format === FORMAT;
  if (whole && state.until > Date.now()) {
    const { bytes, name, type, lastModified } = persistedFile;
    const { doc, work, until } = state;
    return { file: new File([bytes], name, { type, lastModified }), doc, work, until };
  }
  if (persistedFile !== undefined || state !== undefined) await forgetPersisted();
  return null;
}

export async function forgetPersisted(): Promise<void> {
  await inStore("readwrite", (store) => store.clear());
}

export async function forgetOrSayWhy(name: string): Promise<string | null> {
  try {
    await forgetPersisted();
    return null;
  } catch (error) {
    if (error instanceof DOMException) {
      return `This browser wouldn't delete your changes to ${name}. Try again, or clear this site's data in the browser's settings.`;
    }
    return sentenceOf(error);
  }
}
