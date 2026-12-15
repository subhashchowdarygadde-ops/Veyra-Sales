import type { Tx } from "./db.js";
import { newId } from "./ids.js";
import type { RequestContext } from "./context.js";

/**
 * Transactional outbox (ADR-0005). Events are written in the same transaction as the change and
 * relayed later by the worker. Envelope: docs/integration-contracts/event-standards.md.
 */
export interface DomainEvent {
  type: string; // e.g. "organization.created"
  version?: number;
  subjectType: string;
  subjectId: string;
  data: Record<string, unknown>;
}

export async function enqueueEvent(
  tx: Tx,
  ctx: Pick<RequestContext, "orgId" | "userId" | "requestId" | "actorType">,
  event: DomainEvent,
) {
  const id = newId();
  await tx.query(
    `INSERT INTO outbox_events (id, organization_id, event_type, event_version, subject_type, subject_id, actor_type, actor_id, correlation_id, payload)
     VALUES ($1, $2, $3, $4, $5, $6, $10, $7, $8, $9)`,
    [
      id,
      ctx.orgId,
      event.type,
      event.version ?? 1,
      event.subjectType,
      event.subjectId,
      ctx.userId || null,
      ctx.requestId,
      JSON.stringify(event.data),
      ctx.actorType ?? "user",
    ],
  );
  return id;
}
