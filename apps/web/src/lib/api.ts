/**
 * Browser client for the VEYRA Sales API (same-origin via Next.js rewrites).
 * Handles the standard envelope and error format (docs/integration-contracts/api-standards.md)
 * and the double-submit CSRF header.
 */
export interface ApiErrorDetail {
  field?: string;
  code: string;
  message: string;
  /** Related record, e.g. the existing record behind a duplicate warning. */
  ref?: { type: string; id: string; label: string };
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: ApiErrorDetail[] = [],
    readonly requestId?: string,
  ) {
    super(message);
  }

  /** Possible-duplicate or duplicate details that point at existing records. */
  duplicates(): ApiErrorDetail[] {
    return this.details.filter((d) => (d.code === "possible_duplicate" || d.code === "duplicate") && d.ref);
  }

  /** Map of field -> first message, for inline form errors. */
  fieldErrors(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const d of this.details) if (d.field && !out[d.field]) out[d.field] = d.message;
    return out;
  }
}

/** The customer portal has its own session and CSRF cookie, separate from staff sign-in. */
function csrfToken(path: string): string | undefined {
  if (typeof document === "undefined") return undefined;
  const name = path.startsWith("/portal/") ? "veyra_portal_csrf=" : "veyra_csrf=";
  return document.cookie
    .split("; ")
    .find((c) => c.startsWith(name))
    ?.split("=")[1];
}

export interface Envelope<T> {
  data: T;
  meta: { request_id: string; has_more?: boolean; next_cursor?: string | null };
}

export async function api<T>(
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
): Promise<T> {
  return (await apiEnvelope<T>(method, path, body, extraHeaders))?.data as T;
}

/** Same as `api` but returns the whole envelope (for list metadata such as next_cursor). */
export async function apiEnvelope<T>(
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
  extraHeaders: Record<string, string> = {},
): Promise<Envelope<T>> {
  const headers: Record<string, string> = { Accept: "application/json", ...extraHeaders };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const csrf = csrfToken(path);
  if (method !== "GET" && csrf) headers["X-CSRF-Token"] = csrf;
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method,
      headers,
      credentials: "same-origin",
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(
      0,
      "network_error",
      "Could not reach VEYRA Sales. Check your connection and try again.",
    );
  }
  if (res.status === 204) return undefined as unknown as Envelope<T>;
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const e = json?.error;
    throw new ApiError(
      res.status,
      e?.code ?? "internal_error",
      e?.message ?? "Something went wrong",
      e?.details ?? [],
      e?.request_id,
    );
  }
  return json as Envelope<T>;
}

export const apiGet = <T>(path: string) => api<T>("GET", path);
export const apiPost = <T>(path: string, body: unknown = {}) => api<T>("POST", path, body);
export const apiPatch = <T>(path: string, body: unknown) => api<T>("PATCH", path, body);
export const apiPut = <T>(path: string, body: unknown) => api<T>("PUT", path, body);
/**
 * POST with an Idempotency-Key: retrying with the same key (a double click, a network retry)
 * returns the first result instead of recording the payment or refund twice.
 */
export const apiPostOnce = <T>(path: string, body: unknown, key: string) =>
  api<T>("POST", path, body, { "Idempotency-Key": key });
export const newIdempotencyKey = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
export const apiDelete = (path: string) => api<void>("DELETE", path);
