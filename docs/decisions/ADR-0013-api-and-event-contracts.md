# ADR-0013: Checked API and event contracts

Status: Accepted (Phase 7a, 16 Dec 2026)

## Context

Phase 7 asks for API documentation, event contracts and readiness for a future VEYRA Business Hub. The product owner has deferred the Hub and every cross-app integration, so this phase must make VEYRA Sales easy to integrate with later without building anything for the Hub or for Desk now.

Before this phase, the API published an OpenAPI document generated from the route schemas, but no operation had a summary, an operationId, its authentication or its error responses. Events were written to the outbox with free-form payloads: nothing stopped a payload from drifting away from what `event-standards.md` promised.

## Decision

1. **Event catalogue as code.** A new workspace package, `packages/contracts`, holds the catalogue of every event VEYRA Sales writes (31 types), each with its version, subject, module, description and a closed Zod schema for `data`. Money is a decimal string, currency an ISO 4217 code.
2. **Checked on every write.** `enqueueEvent` calls `assertEventContract` before inserting the outbox row. An unknown type, wrong version, wrong subject or non-matching payload throws, which rolls back the business change with it. The customer portal's quotation decision, which used to insert into the outbox directly, now goes through `enqueueEvent` too, and API-CON-001 fails if any other code inserts into `outbox_events`.
3. **Published.** `pnpm --filter @veyra-sales/contracts generate` writes the JSON Schemas (`packages/contracts/events/catalogue.schema.json`) and the readable catalogue (`docs/integration-contracts/event-catalogue.md`). CON-004 fails when either file is stale.
4. **OpenAPI document completed and committed.** `apps/api/src/openapi/` adds a summary (one table, `operations.ts`), a stable operationId, the success and error envelopes, the standard error responses and the security of every operation. `pnpm --filter @veyra-sales/api openapi` writes `docs/api/openapi.json`. API-OAS-001 fails when the file is stale, when a route has no summary or a summary has no route, or when the document is not valid OpenAPI 3.0.3.
5. **One access table, used twice.** `accessFor(method, path)` says whether an operation needs a staff session, a portal session or neither. The OpenAPI document uses it for `security`, and the request hooks use it to refuse an anonymous call to a signed-in route with 401 before its body is parsed or validated. API-OAS-002 calls every signed-in operation anonymously and expects 401.
6. **Hub readiness is documents only.** `docs/integration-contracts/hub-readiness.md` lists what an integration could rely on today and what would have to be built. Nothing in it is built in this phase.

## Consequences

- An event can no longer break its contract silently: the API test suite writes all 31 types at least once, each checked against its schema.
- A contract violation in production fails the user's action instead of storing a bad event. This is deliberate: an event is part of the business record, and a bad one would be relayed to other systems later.
- Response bodies are described by the shared `{ data, meta }` envelope, not field by field. Field-level response schemas remain in `API_DOCUMENTATION.md` and are a later improvement.
- Adding a route now means adding its summary; adding an event means adding it to the catalogue. Both are enforced by tests.
