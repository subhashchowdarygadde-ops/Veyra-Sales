# VEYRA Ecosystem Integration Contracts

> **Scope note (14 Dec 2026):** VEYRA Hub and all cross-app integration are deferred by the product owner. These documents are future-facing notes that keep integration possible later; they create no present-day dependency, and nothing here is being built now. See `docs/architecture/PROJECT_BOUNDARY.md`.

These are **ecosystem-level** contracts shared by all VEYRA applications (VEYRA Sales, Desk, People, Marketing, Finance, Hub). They are technology-neutral: any application, in any language or database, can comply. VEYRA Sales is the first implementer, not the owner.

Status: v0.1 draft, 14 Dec 2026. Desk has not been inspected yet; these contracts must be reconciled with Desk's existing conventions before v1.0. Changes follow semantic versioning; breaking changes require a new major version and a deprecation window.

| Contract | Purpose |
|---|---|
| organization-identity.md | The tenant (organization) identifier shared across apps |
| user-identity.md | The platform user identifier and profile claims |
| authentication-contract.md | How a user or service proves identity, now and with Hub |
| authorization-contract.md | Roles, permissions, app entitlements, record scope |
| api-standards.md | REST conventions, envelopes, errors, pagination, money, time |
| event-standards.md | Event envelope, naming, versioning, delivery guarantees |
| event-catalogue.md | Every event VEYRA Sales writes, with its payload (generated, checked by tests) |
| audit-standards.md | What gets audited and the audit record shape |
| integration-guidelines.md | Rules for building cross-app integrations |
| hub-readiness.md | What VEYRA Sales offers a future integration today, and what is not built |
