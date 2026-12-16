import { assertEventContract, type EventType } from "@veyra-sales/contracts";
import type { Tx } from "./db.js";
import { newId } from "./ids.js";
import type { RequestContext } from "./context.js";

/**
 * Transactional outbox (ADR-0005). Events are written in the same transaction as the change.
 * Envelope: docs/integration-contracts/event-standards.md. Every event is checked against the
 * event catalogue in @veyra-sales/contracts (ADR-0013) before it is written: an event that breaks
 * its contract throws, which rolls back the business change with it, so a malformed event can never
 * be stored or delivered.
 */
export interface DomainEvent {
  type: EventType; // e.g. "organization.created"
  version?: number;
  subjectType: string;
  subjectId: string;
  data: Record<string, unknown>;
}

export async function enqueueEvent(
  tx: Tx,
  ctx: Pick<RequestContext, "orgId" | "userId" | "requestId"> & {
    actorType?: "user" | "system" | "portal_customer";
  },
  event: DomainEvent,
) {
  assertEventContract(event.type, event.version ?? 1, event.subjectType, event.data);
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
