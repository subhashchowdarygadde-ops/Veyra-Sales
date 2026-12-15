/**
 * Application errors map 1:1 onto the ecosystem error format
 * (docs/integration-contracts/api-standards.md).
 */
export type ErrorCode =
  | "validation_failed"
  | "unauthenticated"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "invalid_state_transition"
  | "idempotency_mismatch"
  | "rate_limited"
  | "csrf_failed"
  | "invalid_signature"
  | "gateway_not_configured"
  | "gateway_unavailable"
  | "internal_error";

const STATUS: Record<ErrorCode, number> = {
  validation_failed: 422,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  invalid_state_transition: 409,
  idempotency_mismatch: 422,
  rate_limited: 429,
  csrf_failed: 403,
  invalid_signature: 400,
  gateway_not_configured: 409,
  gateway_unavailable: 502,
  internal_error: 500,
};

export interface ErrorDetail {
  field?: string;
  code: string;
  message: string;
  /** A related record, e.g. the existing record behind a possible_duplicate conflict. */
  ref?: { type: string; id: string; label: string };
}

export class AppError extends Error {
  readonly status: number;
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details: ErrorDetail[] = [],
  ) {
    super(message);
    this.name = "AppError";
    this.status = STATUS[code];
  }
}

export const notFound = (what: string) => new AppError("not_found", `${what} not found`);
export const forbidden = (message = "You do not have permission to do this") =>
  new AppError("forbidden", message);
export const conflict = (message: string, details: ErrorDetail[] = []) =>
  new AppError("conflict", message, details);
export const validation = (message: string, details: ErrorDetail[] = []) =>
  new AppError("validation_failed", message, details);
