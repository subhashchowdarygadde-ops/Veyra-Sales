# API Standards (v0.1)

- **Style:** REST over HTTPS, JSON (UTF-8), OpenAPI 3.1 published per app at `/api/v1/openapi.json`.
- **Versioning:** major version in path (`/api/v1`). Additive changes are non-breaking; breaking changes require `/v2` with ≥ 6 months overlap and `Deprecation`/`Sunset` headers.
- **Naming:** plural kebab-case resources (`/sales-orders`), snake_case JSON fields, ids are UUID strings.
- **Tenant:** the org comes from the authenticated principal, never from a client-supplied header alone. Cross-app calls carry a token whose `org_id` claim is authoritative.
- **Actions:** state transitions as `POST /{resource}/{id}/{action}` (e.g. `/invoices/{id}/issue`).
- **Idempotency:** clients send `Idempotency-Key` (UUID) on POSTs that create or move money; servers store key + request hash + response for ≥ 24 h and replay the stored response.
- **Concurrency:** `ETag`/`If-Match` (or a `version` field) for updates; `409 conflict` on mismatch.

**Success envelope**
```json
{ "data": { ... }, "meta": { "request_id": "..." } }
{ "data": [ ... ], "meta": { "request_id": "...", "next_cursor": "...", "has_more": true } }
```

**Error format** (every app, every error)
```json
{
  "error": {
    "code": "validation_failed",
    "message": "Human-readable summary",
    "details": [ { "field": "lines[0].quantity", "code": "must_be_positive", "message": "..." } ],
    "request_id": "req_..."
  }
}
```
Standard codes: `validation_failed` (422), `unauthenticated` (401), `forbidden` (403), `not_found` (404), `conflict` (409), `idempotency_mismatch` (422), `rate_limited` (429), `invalid_state_transition` (409), `invalid_signature` (400, webhook signature check failed), `gateway_not_configured` (409, online payments not set up on the server), `gateway_unavailable` (502, the payment gateway did not answer; safe to retry), `internal_error` (500). Internal details and stack traces are never returned.

**Pagination:** cursor-based, `?limit=` (default 25, max 100) and `?cursor=`. **Filtering:** `?filter[field]=value`, `?filter[field][gte]=`. **Sorting:** `?sort=field,-other`.

**Time:** RFC 3339 UTC timestamps (`2026-12-14T18:30:00Z`); calendar dates (`issue_date`, `due_date`) as `YYYY-MM-DD` interpreted in the org timezone.

**Money:** `{ "amount": "1180.00", "currency": "INR" }` or sibling fields `total` + `currency`. Amounts are decimal strings, never floats.

**Rate limits:** `429` with `Retry-After`; limits per principal documented in OpenAPI.
