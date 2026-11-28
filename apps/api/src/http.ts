import type {Context} from "hono";
import type {ContentfulStatusCode} from "hono/utils/http-status";
import type {ZodType} from "zod";

export type Bindings = {
  DB: D1Database;
  LIMITER?: {limit(input: {key: string}): Promise<{success: boolean}>};
  AUTH_LIMITER?: Bindings["LIMITER"];
  PUBLIC_ORIGIN?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  GITHUB_APP_ID?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
  GITHUB_APP_SLUG?: string;
  GITHUB_WEBHOOK_SECRET?: string;
  SIGNUP_GITHUB_IDS?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  NOTIFICATION_KEY?: string;
  NOTIFICATION_WEBHOOK_ORIGIN?: string;
};
export type User = {id: string; login: string};
export type Runner = {id: string; workspace_id: string};
export type AppEnv = {
  Bindings: Bindings;
  Variables: {requestId: string; user: User; workspaceId: string; role: "owner" | "member"; runner: Runner};
};
export type AppContext = Context<AppEnv>;
export type Fetcher = (url: string | URL, init?: RequestInit) => Promise<Response>;

export const day = 86_400_000;

export class ApiError extends Error {
  readonly status: ContentfulStatusCode;
  readonly code: string;

  constructor(status: ContentfulStatusCode, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function fail(status: ContentfulStatusCode, code: string, message: string): never {
  throw new ApiError(status, code, message);
}

export function randomToken(): string {
  return encodeHex(crypto.getRandomValues(new Uint8Array(32)));
}

function encodeHex(bytes: Uint8Array): string {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function sha256(value: string): Promise<string> {
  return encodeHex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
}

export async function pkce(verifier: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  return btoa(String.fromCharCode(...hash)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function origin(c: AppContext): string {
  const url = new URL(c.req.url);
  if (c.env.PUBLIC_ORIGIN) {
    const configured = new URL(c.env.PUBLIC_ORIGIN);
    if (configured.href !== configured.origin + "/" || (configured.protocol !== "https:" && !loopback(configured))) {
      fail(503, "origin_config", "Configure a valid application origin.");
    }
    return configured.origin;
  }
  if (loopback(url)) return url.origin;
  return fail(503, "origin_config", "Configure PUBLIC_ORIGIN for this deployment.");
}

function loopback(url: URL): boolean {
  return url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
}

export async function rate(c: AppContext, key: string, limiter=c.env.LIMITER) {
  const result = await limiter?.limit({key});
  if (result && !result.success) {
    c.header("Retry-After", "60");
    fail(429, "request_budget", "Request budget exceeded. Try again in a minute.");
  }
}

export function rejectCrossOrigin(c: AppContext) {
  if (c.req.header("origin") !== origin(c)) fail(403, "origin_mismatch", "Mutation requires a same-origin browser request.");
}

export async function rawBody(c: AppContext, limit = 8192, contentType="application/json"): Promise<string> {
  if (c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase() !== contentType) {
    fail(415, "content_type", "Use "+contentType+".");
  }
  if (Number(c.req.header("content-length")) > limit) fail(413, "body_limit", "Request body is too large.");
  const reader = c.req.raw.body?.getReader();
  if (!reader) fail(400, "missing_body", "A request body is required.");
  let count = 0;
  let text = "";
  const decoder = new TextDecoder("utf-8", {fatal: true});
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      count += chunk.value.byteLength;
      if (count > limit) {
        await reader.cancel();
        fail(413, "body_limit", "Request body is too large.");
      }
      text += decoder.decode(chunk.value, {stream: true});
    }
    return text + decoder.decode();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    return fail(400, "invalid_body", "Request body must be readable UTF-8.");
  } finally {
    reader.releaseLock();
  }
}

export function parse<T>(schema: ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw);
  if (!result.success) {
    const issue = result.error.issues[0];
    fail(400, "validation", [issue?.path.join("."), issue?.message].filter(Boolean).join(" "));
  }
  return result.data;
}

export function decodeJSON(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return fail(400, "invalid_json", "Request body is not valid JSON.");
  }
}

export async function body<T>(c: AppContext, schema: ZodType<T>): Promise<T> {
  return parse(schema, decodeJSON(await rawBody(c)));
}

export function changed(result: D1Result<unknown>): boolean {
  return result.meta.changes > 0;
}
