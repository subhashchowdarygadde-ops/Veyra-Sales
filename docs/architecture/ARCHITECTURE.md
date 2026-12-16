# VEYRA Sales Architecture

Reflects the implementation as of Phase 1. Target architecture and later modules: `docs/BLUEPRINT.md` §8–11.

## System shape

Modular monolith (ADR-0001): one API process (`apps/api`), one web app (`apps/web`), one PostgreSQL database owned by VEYRA Sales. A worker process for the outbox relay, PDFs, emails and scheduled jobs arrives with the first module that needs it (Phase 3/4).

```mermaid
flowchart LR
  Browser -->|HTTPS, session cookie + CSRF header| API
  subgraph API[apps/api - Fastify]
    Hook[onRequest: AuthProvider -> principal, CSRF] --> Routes
    Routes[/api/v1 routes, Zod validation/] --> Services[module services]
    Services --> Shared[withTenant / audit / outbox]
  end
  Shared -->|veyra_app role, SET LOCAL app.org_id| PG[(PostgreSQL 16 + RLS)]
```

## Request lifecycle

1. `genReqId` assigns `req_<uuidv7>` (or accepts a well-formed `X-Request-Id`).
2. `onRequest`: unsign session cookie → `AuthProvider.authenticate` → `req.principal`; CSRF check for unsafe methods.
3. Route schema validation (Zod) → 422 with field details on failure.
4. Route calls `requireTenant(req)` → `RequestContext { orgId, userId, memberId, requestId, ip, userAgent }`.
5. Service opens `withTenant` transaction → `loadGrants().require(permission)` → business logic → `writeAudit` and `enqueueEvent` in the same transaction.
6. Response `{ data, meta: { request_id } }`; errors `{ error: { code, message, details, request_id } }`.

## Modules (implemented)

| Module | Owns | Public API |
|---|---|---|
| identity | users, sessions | `AuthProvider`, `LocalAuthProvider`, `IdentityService`, `identityRoutes` |
| organization | organizations, organization_members, roles, role_permissions, member_roles, invitations, teams, team_members, gst_registrations | services, `loadGrants`, `visibleOwnerIds`, `organizationRoutes` |
| audit | (reads audit_logs) | `auditRoutes` |
| gateway (Phase 5a/5b) | payment_gateways, online_payment_attempts, gateway_events | `GatewayService`, `OnlinePaymentService`, `StripeAdapter`, `RazorpayAdapter`, `gatewayRoutes`, `webhookRoutes` |
| portal (Phase 5d) | portal_access, portal_link_tokens, portal_sessions | `PortalAuthService` (access, one-time links, portal sessions), `PortalService` (the customer's view, through billing's and sales' `portal*` methods), `portalRoutes` (`/portal/*`, own session and CSRF), `portalAccessRoutes` (staff) |
| reports (Phase 6a/6b) | (reads only) | `ReportService` (12 reports over CRM, sales, billing and subscription tables, in the caller's record scope; totals per currency), `DashboardService` (role-aware dashboard metrics and action lists), `reportRoutes` (`/reports`, `/reports/{key}`, `/dashboard`) |
| automation (Phase 6c) | notifications, automation_rules, outbox_consumptions | `AutomationService` (rule settings; engine over outbox events and scheduled checks; email copies through the email queue), `NotificationService` (own notifications only), `automationRoutes` (`/notifications`, `/automation/*`) |
| subscription (Phase 5c) | subscription_plans, subscriptions, subscription_invoices, subscription_dunning, subscription_events | `SubscriptionService` (raises invoices through billing's `InvoiceService`), `subscriptionRoutes`, `schedule` (billing calendar and proration) |

Shared infrastructure: `audit_logs` (append-only), `outbox_events`, `idempotency_keys` (used from Phase 4 for money-moving endpoints).

## Key decisions

- ADR-0001 modular monolith · ADR-0002 stack (Fastify, node-postgres, SQL migrations) · ADR-0003 RLS tenant isolation · ADR-0004 money and immutable documents · ADR-0005 outbox · ADR-0006 global-first · ADR-0007 online payments through the seller's own gateway account · ADR-0008 recurring billing (schedules and subscriptions) · ADR-0009 customer portal · ADR-0010 reports · ADR-0011 dashboard · ADR-0012 notifications and automation · ADR-0013 checked API and event contracts · ADR-0014 session limits, account lockout and password self-service.

## Ecosystem readiness

- Organization and user ids are UUIDs and accept external issuance (VEYRA Hub).
- `users.identity_provider/external_subject` link local users to a future central identity.
- `AuthProvider` can be replaced with OIDC without touching modules.
- Events are written to `outbox_events` with the ecosystem envelope fields (`organization.created`, `organization.member_added` so far).
