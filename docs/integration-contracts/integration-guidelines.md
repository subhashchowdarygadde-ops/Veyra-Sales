# Integration Guidelines (v0.1)

1. **No shared databases.** Apps never read or write another app's database. Integrate via versioned APIs and events only.
2. **Independently deployable.** An app must start and work when other apps are down. Cross-app features degrade gracefully.
3. **Shared identifiers only.** Cross-app references use `org_id`, `user_id` and the owning app's entity UUIDs, stored as opaque external references (`external_refs(app, entity_type, entity_id)`).
4. **Ownership.** Each entity has one owning app (VEYRA Sales owns leads, deals, quotations, invoices, payments; Desk owns tickets; People owns employees). Others hold read copies or references.
5. **Authenticated, authorized, audited.** Every cross-app call carries a token with `org_id`; the receiving app checks entitlement and permissions and writes an audit record.
6. **Idempotent writes.** Cross-app POSTs send `Idempotency-Key`; event consumers dedupe on `event_id`.
7. **Contract-first.** Changes start in OpenAPI / JSON Schema, reviewed before code. Contract tests run in CI of both producer and consumer when both exist.
8. **Technology-neutral.** No requirement that apps share language, framework, ORM or database.
9. **Hub-ready.** Each app exposes: `GET /api/v1/app/manifest` (name, version, navigation entries, permissions), `GET /api/v1/me` (current principal), role list/assign endpoints, notification and task feeds (`/api/v1/feeds/notifications`, `/api/v1/feeds/tasks`) for Hub to aggregate.

**Planned integrations (not built yet):** Hub SSO and unified navigation; Marketing → Sales lead creation (`POST /api/v1/leads` with source app); Desk ← Sales customer summary (company, contacts, open invoices); Finance ← Sales invoices, credit notes, payments via events + API.

**Assumptions to verify with Desk:** id format (UUID?), tenant model and naming, auth mechanism, error format. Differences will be documented here with an adapter plan rather than forcing Desk to change.
