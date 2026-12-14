# User Identity Contract (v0.1)

**User** = a person who signs in to VEYRA apps. Not a CRM contact, not a portal customer, not an employee record in People (those may link to a user, but are separate).

| Field | Type | Rules |
|---|---|---|
| `user_id` | UUID | Globally unique and immutable across the ecosystem. |
| `email` | string | Unique per identity provider; verified flag required. Can change; never used as a key. |
| `name`, `avatar_url`, `locale`, `timezone` | | Profile claims, cacheable. |
| `status` | `active \| disabled` | |

**Membership.** `(org_id, user_id)` membership is per organization; a user can belong to many orgs. Each app keeps its own membership/role data until Hub centralizes it.

**Token claims (when Hub issues tokens):** `sub` = `user_id`, `org_id`, `email`, `email_verified`, `name`, `apps` (entitled app ids), `amr`, `iat`, `exp`, `iss`, `aud`.

**Local-to-central migration.** Apps that create users locally store `external_subject` and `identity_provider` columns so local users can later be linked to Hub identities without changing `user_id`.

**Other principals:** service accounts (`principal_type = service`) and API keys are distinct principal types and appear in audit records as such.
