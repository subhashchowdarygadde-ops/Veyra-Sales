import type { Tx } from "./db.js";
import { newId } from "./ids.js";
import type { RequestContext } from "./context.js";

/**
 * Writes an audit record inside the caller's transaction, so the audit entry commits or rolls
 * back together with the change it describes. Shape: docs/integration-contracts/audit-standards.md.
 */
export interface AuditEntry {
  action: string;
  entityType: string;
  entityId: string | null;
  changes?: Record<string, { from: unknown; to: unknown }> | Record<string, unknown> | null;
  reason?: string | null;
}

const SENSITIVE_KEYS = new Set([
  "password",
  "password_hash",
  "token",
  "token_hash",
  "secret",
  "secret_key",
  "webhook_secret",
]);

function mask(changes: AuditEntry["changes"]): AuditEntry["changes"] {
  if (!changes) return null;
  return Object.fromEntries(
    Object.entries(changes).map(([k, v]) => [k, SENSITIVE_KEYS.has(k) ? "[redacted]" : v]),
  );
}

export async function writeAudit(
  tx: Tx,
  ctx: Omit<RequestContext, "memberId" | "actorType"> & {
    memberId?: string | null;
    actorType?: RequestContext["actorType"] | "portal_customer";
  },
  entry: AuditEntry,
) {
  await tx.query(
    `INSERT INTO audit_logs (id, organization_id, actor_type, actor_id, action, entity_type, entity_id, changes, reason, request_id, ip, user_agent)
     VALUES ($1, $2, $12, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      newId(),
      ctx.orgId,
      ctx.userId || null,
      entry.action,
      entry.entityType,
      entry.entityId,
      entry.changes ? JSON.stringify(mask(entry.changes)) : null,
      entry.reason ?? null,
      ctx.requestId,
      ctx.ip,
      ctx.userAgent,
      ctx.actorType ?? "user",
    ],
  );
}

/** Field-level diff of the keys present in `patch`. */
export function diff<T extends Record<string, unknown>>(
  before: T,
  patch: Partial<T>,
): Record<string, { from: unknown; to: unknown }> {
  const out: Record<string, { from: unknown; to: unknown }> = {};
  for (const [key, to] of Object.entries(patch)) {
    if (to !== undefined && before[key] !== to) out[key] = { from: before[key], to };
  }
  return out;
}
