import { GatewayError } from "../domain/adapter.js";

/** Form-encode nested params the way Stripe expects: a[b][0][c]=v. */
export function formEncode(params: Record<string, unknown>, prefix = ""): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v))
      v.forEach((item, i) => {
        if (item !== null && typeof item === "object")
          out.push(...formEncode(item as Record<string, unknown>, `${key}[${i}]`));
        else out.push(`${encodeURIComponent(`${key}[${i}]`)}=${encodeURIComponent(String(item))}`);
      });
    else if (typeof v === "object") out.push(...formEncode(v as Record<string, unknown>, key));
    else out.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`);
  }
  return out;
}

export interface HttpRequest {
  method: "GET" | "POST";
  url: string;
  headers: Record<string, string>;
  body?: string;
  timeoutMs: number;
}

/**
 * One HTTP call to a gateway. Network errors, timeouts, 429 and 5xx are retryable; other 4xx are
 * not (bad keys, invalid request). The error message carries the gateway's own message, never the
 * request (which holds no secrets in the body, but may in headers).
 */
export async function gatewayFetch<T>(
  req: HttpRequest,
  errorOf: (status: number, body: unknown) => { message: string; code?: string },
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.body,
      signal: AbortSignal.timeout(req.timeoutMs),
    });
  } catch (err) {
    const timedOut = err instanceof Error && err.name === "TimeoutError";
    throw new GatewayError(
      timedOut ? "The payment gateway did not answer in time" : "Could not reach the payment gateway",
      true,
    );
  }
  const text = await res.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!res.ok) {
    const { message, code } = errorOf(res.status, body);
    throw new GatewayError(message, res.status === 429 || res.status >= 500, res.status, code);
  }
  return body as T;
}
