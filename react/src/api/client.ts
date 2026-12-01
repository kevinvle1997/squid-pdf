import type { paths } from "./schema";
import type {
  AccountState,
  Document,
  Edit,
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

async function problemOf(response: Response): Promise<Problem> {
  const type = response.headers.get("content-type") ?? "";
  if (PROBLEM_TYPES.some((json) => type.startsWith(json))) {
    return (await response.json()) as ProblemInfo;
  }
  return { ...UNREACHABLE, status: response.status };
}

// Every call names its route and method as the OpenAPI writes them, so what it sends and what comes back are the
// schema's: a route the server drops, or a body or reply it reshapes, fails `npm run typecheck` here.

type Method = "get" | "put" | "post" | "delete";
type Route = keyof paths;

/** The methods a route answers: the schema writes the others as `?: never`. */
type MethodOf<R extends Route> = { [M in Method]: [paths[R][M]] extends [undefined] ? never : M }[Method];

type Operation<R extends Route, M extends MethodOf<R>> = NonNullable<paths[R][M]>;

type ParameterOf<O, K extends string> = O extends { parameters: Record<K, infer V> } ? V : never;
type BodyOf<O> = O extends { requestBody: { content: { "application/json": infer B } } } ? B : never;
type SuccessOf<O> = O extends { responses: infer R } ? R[Extract<keyof R, 200 | 201 | 202 | 204>] : never;
type ReplyOf<O> = SuccessOf<O> extends { content: { "application/json": infer T } } ? T : never;

/** A field the operation takes is required; one it doesn't can't be passed. */
type Field<K extends string, V> = [V] extends [never] ? { [_ in K]?: never } : { [_ in K]: V };

type Request<O> = Field<"path", ParameterOf<O, "path">> &
  Field<"query", ParameterOf<O, "query">> &
  Field<"body", BodyOf<O>> & {
    /** Sent as it is. The schema doesn't describe a raw upload's body, so it's not checked against it. */
    file?: Blob;
    signal?: AbortSignal;
  };

/** The request is optional where the operation needs nothing in it. */
type Args<O> = Partial<Request<O>> extends Request<O> ? [request?: Request<O>] : [request: Request<O>];

interface LooseRequest {
  path?: Record<string, string | number>;
  query?: Record<string, string | number>;
  body?: object;
  file?: Blob;
  signal?: AbortSignal;
}

// Each takes the typed request as `args`, read once as the loose shape every route's request fits.
function requestOf(args: unknown[]): LooseRequest {
  return (args[0] ?? {}) as LooseRequest;
}

function urlOf<R extends Route, M extends MethodOf<R>>(_method: M, route: R, ...args: Args<Operation<R, M>>): string {
  return filled(route, requestOf(args));
}

function filled(route: string, { path = {}, query }: LooseRequest): string {
  const url = route.replace(/\{(\w+)\}/g, (_, name: string) => encodeURIComponent(String(path[name])));
  if (!query) return url;
  return `${url}?${new URLSearchParams(Object.entries(query).map(([name, value]) => [name, String(value)]))}`;
}

async function send<R extends Route, M extends MethodOf<R>>(
  method: M,
  route: R,
  ...args: Args<Operation<R, M>>
): Promise<Response> {
  return sent(method, route, requestOf(args));
}

/** The one cast of a reply: FastAPI writes the schema from the models it replies with. */
async function jsonFrom<R extends Route, M extends MethodOf<R>>(
  method: M,
  route: R,
  ...args: Args<Operation<R, M>>
): Promise<ReplyOf<Operation<R, M>>> {
  const response = await sent(method, route, requestOf(args));
  return (await response.json()) as ReplyOf<Operation<R, M>>;
}

async function sent(method: Method, route: string, request: LooseRequest): Promise<Response> {
  const { body, file, signal } = request;
  const init: RequestInit = body
    ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
    : { body: file };
  let response: Response;
  try {
    response = await fetch(filled(route, request), { ...init, method: method.toUpperCase(), signal });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ProblemError(UNREACHABLE);
  }
  if (!response.ok) throw new ProblemError(await problemOf(response));
  return response;
}

/** XMLHttpRequest, not fetch: only it reports bytes sent. */
export function upload(file: Blob, onProgress: (sent: number, total: number) => void): Promise<Document> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", urlOf("post", "/api/documents"));
    request.setRequestHeader("content-type", "application/pdf");
    request.responseType = "json";
    request.upload.onprogress = (event) => onProgress(event.loaded, event.total);
    request.onload = () => {
      if (request.status === 201) return resolve(request.response as ReplyOf<Operation<"/api/documents", "post">>);
      const problem = (request.response as ProblemInfo | null) ?? { ...UNREACHABLE, status: request.status };
      reject(new ProblemError(problem));
    };
    request.onerror = () => reject(new ProblemError(UNREACHABLE));
    request.send(file);
  });
}

export async function documentOf(docId: string): Promise<Document> {
  return jsonFrom("get", "/api/documents/{doc_id}", { path: { doc_id: docId } });
}

export async function stillThere(docId: string): Promise<boolean> {
  try {
    await send("get", "/api/documents/{doc_id}", { path: { doc_id: docId } });
    return true;
  } catch (error) {
    return !isGone(error);
  }
}

export async function putFont(docId: string, fontName: string, file: Blob): Promise<Document> {
  return jsonFrom("put", "/api/documents/{doc_id}/fonts/{font_name}", {
    path: { doc_id: docId, font_name: fontName },
    file,
  });
}

export async function deleteFont(docId: string, fontName: string): Promise<Document> {
  return jsonFrom("delete", "/api/documents/{doc_id}/fonts/{font_name}", {
    path: { doc_id: docId, font_name: fontName },
  });
}

export async function fontList(build: string): Promise<FontList> {
  return jsonFrom("get", "/api/fonts", { query: { build } });
}

export async function terms(): Promise<Terms | null> {
  return jsonFrom("get", "/api/terms");
}

export async function account(): Promise<AccountState> {
  return jsonFrom("get", "/api/account");
}

export async function askForLink(email: string): Promise<LinkSent> {
  return jsonFrom("post", "/api/account/link", { body: { email } });
}

export async function signIn(token: string): Promise<AccountState> {
  return jsonFrom("post", "/api/account/sign-in", { body: { token } });
}

export async function signOut(): Promise<AccountState> {
  return jsonFrom("post", "/api/account/sign-out");
}

export async function checkout(): Promise<PaymentPage> {
  return jsonFrom("post", "/api/account/checkout");
}

export async function billingPortal(): Promise<PaymentPage> {
  return jsonFrom("post", "/api/account/billing-portal");
}

/** Unrotated, `scale` pixels per point. */
export function pageUrl(doc: Document, page: number, scale: number): string {
  return urlOf("get", "/api/documents/{doc_id}/pages/{n}", {
    path: { doc_id: doc.id, n: page },
    query: { scale, build: doc.build },
  });
}

/** Asked again only to learn why it failed. */
export async function pageImage(doc: Document, page: number, scale: number): Promise<void> {
  await send("get", "/api/documents/{doc_id}/pages/{n}", {
    path: { doc_id: doc.id, n: page },
    query: { scale, build: doc.build },
  });
}

export async function renderStrips(docId: string, body: RenderBody, signal: AbortSignal): Promise<Render> {
  return jsonFrom("post", "/api/documents/{doc_id}/render", { path: { doc_id: docId }, body, signal });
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
  const response = await send("post", "/api/documents/{doc_id}/export", {
    path: { doc_id: docId },
    body: { edits, pages: pages && [...pages] },
    signal,
  });
  const skipped = (response.headers.get("squid-skipped-edits") ?? "")
    .split(",")
    .filter((position) => position.trim() !== "")
    .map(Number);
  return { pdf: await response.blob(), skipped, notices: noticesOf(response.headers.get("squid-notices")) };
}

/** The export's `Squid-Notices`: a JSON list, or no header when saving said nothing of the file. */
export function noticesOf(header: string | null): FileNoticeInfo[] {
  if (header === null) return [];
  const notices: unknown = JSON.parse(header);
  if (!Array.isArray(notices)) throw new Error(`Squid-Notices isn't a list: ${header}`);
  return notices as FileNoticeInfo[];
}
