import type {
  AccountState,
  Document,
  Edit,
  Feedback,
  FeedbackLimits,
  FeedbackSent,
  FileNoticeInfo,
  FontList,
  LinkSent,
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
const REQUEST_ID = "squid-request-id";
// Enough to find in the log what led to a problem; a longer list would only show the scrolling before it.
const REQUEST_IDS_MOST = 5;
const requestIds: string[] = [];

/** One that asked for work or failed: a page image that came is no news to anyone reading the log. */
function noteRequestId(id: string | null) {
  if (id === null) return;
  requestIds.push(id);
  if (requestIds.length > REQUEST_IDS_MOST) requestIds.shift();
}

/** The log's ids for this browser's last few requests, oldest first: each names nothing but its lines there. */
export function recentRequestIds(): string[] {
  return [...requestIds];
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
  const answered = response.ok || response.status === NOT_MODIFIED;
  if (init.method !== undefined || !answered) noteRequestId(response.headers.get(REQUEST_ID));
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
      noteRequestId(request.getResponseHeader(REQUEST_ID));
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

export async function feedbackLimits(): Promise<FeedbackLimits | null> {
  return jsonFrom("/api/feedback");
}

export async function sendFeedback(feedback: Feedback): Promise<FeedbackSent> {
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
  notices: FileNoticeInfo[];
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
  const notices = JSON.parse(response.headers.get("squid-notices") ?? "[]") as FileNoticeInfo[];
  return { pdf: await response.blob(), skipped, notices };
}
