# Audit Standards (v0.1)

**Must be audited:** create/update/delete/archive of business records; every state transition of financial documents (issue, send, accept, void, apply, refund, reverse); payment recording and allocation; permission, role, membership and settings changes; sign-ins, failed sign-ins, API key creation/revocation; data exports; portal access to documents.

**Record shape**
| Field | Notes |
|---|---|
| `audit_id` | UUID |
| `org_id` | tenant |
| `occurred_at` | UTC |
| `actor_type` / `actor_id` | user, service, api_key, portal_customer, system |
| `action` | e.g. `invoice.issued`, `deal.updated` |
| `entity_type` / `entity_id` | |
| `changes` | field-level before/after for updates (sensitive fields masked) |
| `reason` | required for voids, overrides, reversals |
| `request_id`, `ip`, `user_agent` | |
| `source_app` | e.g. `veyra-sales` |

**Rules:** append-only (no update/delete grants for the application role); retained ≥ 8 years for financial actions (aligns with Indian record-keeping norms **[Verify]**), configurable for others; queryable per entity and exportable; Hub may later aggregate audit streams via API or events.
