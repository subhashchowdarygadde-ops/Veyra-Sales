import { createHash } from "node:crypto";
import type { RequestContext } from "./context.js";
import type { Tx } from "./db.js";
import { AppError } from "./errors.js";

/**
 * Idempotency-Key support for requests that move money (docs/integration-contracts/api-standards.md).
 * Runs inside the caller's tenant transaction: the key row is inserted first, so a concurrent retry
 * with the same key waits for the first request to commit and then replays its stored response.
 * A rolled-back request leaves no key behind and can be retried.
 */
export async function withIdempotency<T>(
  tx: Tx,
  ctx: RequestContext,
  key: string | undefined,
  request: unknown,
  fn: () => Promise<T>,
): Promise<T> {
  if (!key) return fn();
  if (!/^[A-Za-z0-9_-]{8,100}$/.test(key))
    throw new AppError("validation_failed", "Idempotency-Key must be 8–100 letters, digits, - or _", [
      { field: "Idempotency-Key", code: "invalid", message: "Use a UUID" },
    ]);
  const hash = createHash("sha256").update(JSON.stringify(request)).digest("hex");
  const { rowCount } = await tx.query(
    `INSERT INTO idempotency_keys (organization_id, key, principal_id, request_hash) VALUES ($1,$2,$3,$4)
     ON CONFLICT DO NOTHING`,
    [ctx.orgId, key, ctx.userId, hash],
  );
  if (rowCount === 0) {
    const { rows } = await tx.query<{ request_hash: string; response_body: T | null }>(
      "SELECT request_hash, response_body FROM idempotency_keys WHERE key = $1 AND principal_id = $2",
      [key, ctx.userId],
    );
    const existing = rows[0]!;
    if (existing.request_hash !== hash)
      throw new AppError("idempotency_mismatch", "This Idempotency-Key was used with a different request");
    if (existing.response_body !== null) return existing.response_body;
  }
  const result = await fn();
  await tx.query(
    "UPDATE idempotency_keys SET response_status = 200, response_body = $3 WHERE key = $1 AND principal_id = $2",
    [key, ctx.userId, JSON.stringify(result)],
  );
  return result;
}
