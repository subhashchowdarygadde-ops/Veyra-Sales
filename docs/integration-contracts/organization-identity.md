# Organization Identity Contract (v0.1)

**Organization** = a tenant: the business that subscribes to VEYRA apps. It is *not* a customer company inside a CRM.

| Field | Type | Rules |
|---|---|---|
| `org_id` | UUID (RFC 9562, v7 preferred) | Globally unique, immutable, never reused. Same value in every VEYRA app for the same tenant. |
| `org_slug` | string `[a-z0-9-]{3,48}` | Human-friendly, unique, may change; never used as a foreign key. |
| `legal_name`, `display_name` | string | |
| `country` | ISO 3166-1 alpha-2 | |
| `timezone` | IANA tz | Default `Asia/Kolkata` for India. |
| `default_currency` | ISO 4217 | |
| `status` | `active \| suspended \| closed` | |

**Issuance.** Until VEYRA Hub exists, each app may create organizations locally but must generate a UUID and must accept an externally supplied `org_id` (so Hub can later become the issuer). When Hub exists, Hub is the system of record; apps store `org_id` and a local profile cache.

**Entitlements.** Hub will publish which apps an organization subscribes to (`org.app_entitlement.changed` event, see event-standards). Apps must refuse access for orgs without an active entitlement once Hub enforcement is turned on.

**Rules.** Every tenant-owned record in every app carries `org_id`. No app reads another app's database to resolve an org.
