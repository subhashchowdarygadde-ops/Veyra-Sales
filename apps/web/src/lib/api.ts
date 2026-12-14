/**
 * Browser client for the VEYRA Sales API (same-origin via Next.js rewrites).
 * Handles the standard envelope and error format (docs/integration-contracts/api-standards.md)
 * and the double-submit CSRF header.
 */
export interface ApiErrorDetail {
  field?: string;
  code: string;
  message: string;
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

  /** Map of field -> first message, for inline form errors. */
  fieldErrors(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const d of this.details) if (d.field && !out[d.field]) out[d.field] = d.message;
    return out;
  }
}

function csrfToken(): string | undefined {
  if (typeof document === "undefined") return undefined;
  return document.cookie
    .split("; ")
    .find((c) => c.startsWith("veyra_csrf="))
    ?.split("=")[1];
}

export async function api<T>(
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const csrf = csrfToken();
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
  if (res.status === 204) return undefined as T;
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
  return json.data as T;
}

export const apiGet = <T>(path: string) => api<T>("GET", path);
export const apiPost = <T>(path: string, body: unknown = {}) => api<T>("POST", path, body);
export const apiPatch = <T>(path: string, body: unknown) => api<T>("PATCH", path, body);
export const apiPut = <T>(path: string, body: unknown) => api<T>("PUT", path, body);
export const apiDelete = (path: string) => api<void>("DELETE", path);
