# Event Standards (v0.1)

**Envelope** (JSON, CloudEvents-compatible field meanings)
```json
{
  "event_id": "0193b8e2-...",          // UUID, unique; consumers dedupe on this
  "event_type": "invoice.issued",       // <entity>.<past_tense_verb>
  "event_version": 1,                   // integer schema version of `data`
  "source": "veyra-sales",              // app identifier
  "org_id": "…",                        // tenant
  "occurred_at": "2026-12-14T18:30:00Z",
  "actor": { "type": "user", "id": "…" },
  "subject": { "type": "invoice", "id": "…" },
  "correlation_id": "…",                // ties events from one user action
  "data": { ... }                       // versioned payload, money as decimal strings
}
```

**Naming:** lowercase `entity.verb_past` (`lead.created`, `deal.stage_changed`, `deal.won`, `quotation.accepted`, `invoice.issued`, `invoice.overdue`, `payment.received`, `payment.allocated`, `credit_note.issued`, `subscription.renewed`).

**Versioning:** additive fields keep the version; removing/renaming bumps `event_version`; producers publish both versions during migration. JSON Schemas live in each app's `packages/contracts/events/` and are published with its OpenAPI.

**Delivery:** at-least-once. Producers use a **transactional outbox** (event row written in the same DB transaction as the change; a relay publishes it). Consumers must be idempotent (dedupe by `event_id`) and tolerate out-of-order delivery (use `occurred_at` and entity versions).

**Transport:** v1 = signed HTTPS webhooks (`X-Veyra-Signature: t=<ts>,v1=<HMAC-SHA256>`; reject if timestamp skew > 5 min), retried with exponential backoff for 72 h. A message bus may be adopted later without changing the envelope.

**Privacy:** payloads carry ids and business facts needed by consumers, not full PII dumps. Consumers fetch details through the API with their own authorization.
