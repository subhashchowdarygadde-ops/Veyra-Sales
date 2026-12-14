# Changelog

All notable changes to VEYRA Sales. Format: [Keep a Changelog](https://keepachangelog.com/), versions follow SemVer.

## [Unreleased]

### Added
- Phase 2 CRM: migration `0002_crm` (companies, addresses, contacts, leads, pipelines and stages, deals and stage history, activities and notes, tags, per-org record numbers) with forced RLS; `crm:export` and `crm:import` permissions.
- CRM API: companies with GSTIN validation and duplicate detection, addresses, Customer 360; contacts; leads with duplicate warnings, status rules, cursor pagination, CSV import (dry run first); lead conversion to company + contact + optional deal in one transaction; pipelines and stages with a seeded default pipeline; deals with a Kanban board, stage moves, won/lost rules and stage history; activities with today/overdue/upcoming views in the organization's timezone; tags; CSV export with formula-injection protection; outbox events `lead.*`, `company.created`, `contact.created`, `deal.*`, `activity.completed`.
- CRM screens: leads (list, detail, import, conversion), companies and Customer 360, contacts, deals board and list, deal detail, activity center, pipeline settings, dashboard action center.
- Phase 0 blueprint, competitor analysis, GST and calculation rules, ecosystem integration contracts, ADRs 0001–0005.
- Monorepo (pnpm workspaces), strict TypeScript, ESLint, Prettier, GitHub Actions CI with PostgreSQL 16.
- `packages/money`: decimal document calculation engine (line and document discounts, tax-exclusive and tax-inclusive pricing, round-off), GST component resolution (CGST/SGST/UTGST/IGST/cess, SEZ/export/LUT), GSTIN validation, pro-rata allocation, invoice balance/overdue/ageing helpers, financial-year numbering.
- `database`: migration runner (up/down/reset, checksum protection), platform schema (users, organizations, sessions, members, roles, permissions, teams, invitations, GST registrations, audit log, outbox, idempotency keys), row-level security on every tenant table.
- `apps/api`: Fastify API with sign-up/login/logout, server-side sessions, CSRF protection, rate limiting, organization onboarding with seeded system roles, invitations, member role/status management with owner protection, custom roles, teams, GST registrations, audit log API, OpenAPI document, health checks, standard error envelope.
- `apps/web`: Next.js app with VEYRA design tokens and components, sign-in, sign-up, invitation acceptance, onboarding, permission-aware sidebar with organization switcher, dashboard setup checklist, settings for organization, GST registrations, users and invitations, teams, roles (read-only) and audit log.
- Playwright end-to-end tests (system Chrome) and a CI job for them.
- Project boundary document (VEYRA Sales independent of VEYRA Desk; Hub deferred) and a guard so database resets only touch `veyra_sales*` databases.
