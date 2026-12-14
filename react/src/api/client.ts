import type {
  AccountState,
  Document,
  Edit,
  FeedbackBody,
  FeedbackSent,
  FeedbackState,
  FontList,
  LinkSent,
  NoticeInfo,
  PaymentPage,
  Problem,
  ProblemInfo,
  Render,
  RenderBody,
  Terms,
} from "./types";

export class ProblemError extends Error {
  readonly problem: Problem;

  constructor(problem: Problem) {
    super(problem.detail);
    this.name = "ProblemError";
    this.problem = problem;
  }
}

export function isGone(error: unknown): boolean {
  return error instanceof ProblemError && error.problem.status === 404;
}

// When nothing answers (no network, or the proxy failed), there's no Problem, so the browser says it.
const UNREACHABLE: Problem = {
  type: "unreachable",
  status: 0,
  detail: "Couldn't reach the server. Check your connection and try again.",
  code: "unreachable",
  params: {},
};

const PROBLEM_TYPES = ["application/problem+json", "application/json"];
const REQUEST_ID_HEADER = "squid-request-id";
// Sent with feedback, so the log's lines for what went wrong can be found: the last few are enough.
const REQUEST_IDS_KEPT = 5;
const recentRequestIds: string[] = [];

function noteRequestId(requestId: string | null): void {
  if (requestId === null) return;
  recentRequestIds.push(requestId);
  if (recentRequestIds.length > REQUEST_IDS_KEPT) recentRequestIds.shift();
}

export function lastRequestIds(): string[] {
  return [...recentRequestIds];
}
// Only a read asked with an ETag gets it: the browser stores no document, so it never asks one itself.
const NOT_MODIFIED = 304;

async function problemOf(response: Response): Promise<Problem> {
  const type = response.headers.get("content-type") ?? "";
  if (PROBLEM_TYPES.some((json) => type.startsWith(json))) {
    return (await response.json()) as ProblemInfo;
  }
  return { ...UNREACHABLE, status: response.status };
}

async function send(url: string, init: RequestInit = {}): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ProblemError(UNREACHABLE);
  }
  noteRequestId(response.headers.get(REQUEST_ID_HEADER));
  const answered = response.ok || response.status === NOT_MODIFIED;
  if (!answered) throw new ProblemError(await problemOf(response));
  return response;
}

async function jsonFrom<T>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await send(url, init);
  return (await response.json()) as T;
}

/** XMLHttpRequest, not fetch: only it reports bytes sent. */
export function upload(file: Blob, onProgress: (sent: number, total: number) => void): Promise<Document> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", "/api/documents");
    request.setRequestHeader("content-type", "application/pdf");
    request.responseType = "json";
    request.upload.onprogress = (event) => onProgress(event.loaded, event.total);
    request.onload = () => {
      noteRequestId(request.getResponseHeader(REQUEST_ID_HEADER));
      if (request.status === 201) return resolve(request.response as Document);
      const problem = (request.response as ProblemInfo | null) ?? { ...UNREACHABLE, status: request.status };
      reject(new ProblemError(problem));
    };
    request.onerror = () => reject(new ProblemError(UNREACHABLE));
    request.send(file);
  });
}

export interface DocumentRead {
  readonly doc: Document;
  readonly etag: string | null;
}

/** A 304 says `known` still holds, until the expiry the read moved. */
export async function documentOf(docId: string, known: DocumentRead): Promise<DocumentRead> {
  const response = await documentResponse(docId, known.etag);
  const etag = response.headers.get("etag");
  if (response.status === NOT_MODIFIED) {
    const expiresAt = response.headers.get("squid-expires-at") ?? known.doc.expires_at;
    return { doc: { ...known.doc, expires_at: expiresAt }, etag };
  }
  return { doc: (await response.json()) as Document, etag };
}

export async function stillThere(docId: string, etag: string | null): Promise<boolean> {
  try {
    await documentResponse(docId, etag);
    return true;
  } catch (error) {
    return !isGone(error);
  }
}

async function documentResponse(docId: string, etag: string | null): Promise<Response> {
  return send(`/api/documents/${docId}`, etag === null ? {} : { headers: { "if-none-match": etag } });
}

export async function putFont(docId: string, fontName: string, file: Blob): Promise<Document> {
  return jsonFrom(`/api/documents/${docId}/fonts/${encodeURIComponent(fontName)}`, { method: "PUT", body: file });
}

export async function deleteFont(docId: string, fontName: string): Promise<Document> {
  return jsonFrom(`/api/documents/${docId}/fonts/${encodeURIComponent(fontName)}`, { method: "DELETE" });
}

export async function fontList(build: string): Promise<FontList> {
  return jsonFrom(`/api/fonts?${new URLSearchParams({ build })}`);
}

export async function terms(): Promise<Terms | null> {
  return jsonFrom("/api/terms");
}

export async function feedbackState(): Promise<FeedbackState> {
  return jsonFrom("/api/feedback");
}

export async function sendFeedback(feedback: FeedbackBody): Promise<FeedbackSent> {
  return jsonFrom("/api/feedback", json(feedback));
}

export async function account(): Promise<AccountState> {
  return jsonFrom("/api/account");
}

export async function askForLink(email: string): Promise<LinkSent> {
  return jsonFrom("/api/account/link", json({ email }));
}

export async function signIn(token: string): Promise<AccountState> {
  return jsonFrom("/api/account/sign-in", json({ token }));
}

export async function signOut(): Promise<AccountState> {
  return jsonFrom("/api/account/sign-out", { method: "POST" });
}

export async function checkout(): Promise<PaymentPage> {
  return jsonFrom("/api/account/checkout", { method: "POST" });
}

export async function billingPortal(): Promise<PaymentPage> {
  return jsonFrom("/api/account/billing-portal", { method: "POST" });
}

function json(body: object): RequestInit {
  return { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

/** Unrotated, `scale` pixels per point. */
export function pageUrl(doc: Document, page: number, scale: number): string {
  const query = new URLSearchParams({ scale: String(scale), build: doc.build });
  return `/api/documents/${doc.id}/pages/${page}?${query}`;
}

/** A lossy JPEG of a page of pictures, on `pageUrl`'s pixels, for the moment before that one lands. */
export function quickPageUrl(doc: Document, page: number, scale: number): string {
  const query = new URLSearchParams({ scale: String(scale), build: doc.build });
  return `/api/documents/${doc.id}/pages/${page}/quick?${query}`;
}

export async function pageImage(address: string): Promise<Blob> {
  const response = await send(address);
  return response.blob();
}

export async function renderStrips(docId: string, body: RenderBody, signal: AbortSignal): Promise<Render> {
  return jsonFrom(`/api/documents/${docId}/render`, { ...json(body), signal });
}

export interface Exported {
  pdf: Blob;
  skipped: number[];
  notices: NoticeInfo[]; // what saving did to the whole file, and each edit it left out
}

export async function exportPdf(
  docId: string,
  edits: Edit[],
  { pages, signal }: { pages?: readonly number[]; signal?: AbortSignal } = {},
): Promise<Exported> {
  const response = await send(`/api/documents/${docId}/export`, { ...json({ edits, pages }), signal });
  const skipped = (response.headers.get("squid-skipped-edits") ?? "")
    .split(",")
    .filter((position) => position.trim() !== "")
    .map(Number);
  const notices = JSON.parse(response.headers.get("squid-notices") ?? "[]") as NoticeInfo[];
  return { pdf: await response.blob(), skipped, notices };
}
