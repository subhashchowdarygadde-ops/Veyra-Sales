# Event Standards (v0.2)

> **v0.2 (16 Dec 2026):** VEYRA Sales now implements this envelope with a checked catalogue. The full list of event types and their payloads is in [event-catalogue.md](event-catalogue.md); the JSON Schemas are in `packages/contracts/events/catalogue.schema.json`. Every event is checked against its schema before it is written (ADR-0013). What is built and what is not is listed under "Status in VEYRA Sales" at the end.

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

**Naming:** lowercase `entity.verb_past` (for example `lead.created`, `deal.stage_changed`, `deal.won`, `quotation.accepted`, `invoice.issued`, `credit_note.issued`). The names VEYRA Sales uses are exactly those in the catalogue.

**Versioning:** additive fields keep the version; removing/renaming bumps `event_version`; producers publish both versions during migration. JSON Schemas live in each app's `packages/contracts/events/` and are published with its OpenAPI. In VEYRA Sales a test fails if the published file differs from the catalogue in code.

**Delivery:** at-least-once. Producers use a **transactional outbox** (event row written in the same DB transaction as the change; a relay publishes it). Consumers must be idempotent (dedupe by `event_id`) and tolerate out-of-order delivery (use `occurred_at` and entity versions).

**Transport:** v1 = signed HTTPS webhooks (`X-Veyra-Signature: t=<ts>,v1=<HMAC-SHA256>`; reject if timestamp skew > 5 min), retried with exponential backoff for 72 h. A message bus may be adopted later without changing the envelope.

**Privacy:** payloads carry ids and business facts needed by consumers, not full PII dumps. Consumers fetch details through the API with their own authorization.

## Status in VEYRA Sales (16 Dec 2026)

| Part | Status |
|---|---|
| Envelope fields | Stored on every outbox row: `id` (event_id), `event_type`, `event_version`, `organization_id` (org_id), `occurred_at`, `actor_type` and `actor_id` (actor), `subject_type` and `subject_id` (subject), `correlation_id` (the request id), `payload` (data). `source` is always `veyra-sales`. The envelope's JSON Schema is in the catalogue file. |
| Catalogue and schemas | Built: 31 event types at version 1, each checked on write. |
| Transactional outbox | Built: the event row is written in the same database transaction as the change. |
| In-app consumers | Built: notifications and automation (ADR-0012) read the outbox and record each event they handle in `outbox_consumptions`, so each is handled once. |
| Delivery to other applications (signed webhooks, retries) | **Not built.** Deferred with the Hub and all cross-app integration. `outbox_events` already has `published_at`, `attempts` and `last_error` for a relay. |
| Actor types | `user`, `system` (background jobs and verified payment webhooks), `portal_customer` (customer portal and shared links). |
