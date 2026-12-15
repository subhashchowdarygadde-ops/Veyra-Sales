# Project Boundary: VEYRA Sales vs VEYRA Desk

Status: binding product-owner instruction, 14 Dec 2026.

**VEYRA Sales is an independent product. VEYRA Desk is a sibling product and a read-only reference, never a dependency. VEYRA Hub and all cross-app integration are out of scope for now.**

## Where each project lives

| | VEYRA Sales | VEYRA Desk |
|---|---|---|
| Source of truth | GitHub `subhashchowdarygadde-ops/veyra-sales` | Owner's own copy (not in any repository attached to this work) |
| Working copy used for development | `/home/user/veyra-sales` (git clone) | none: Desk is never developed here |
| Reference copy | n/a | Uploaded snapshot in project files `veyra/` (`Veyra/` folder + backup zips). Inspected only through a separate read-only copy (`chmod -R a-w`) in a scratch folder; the upload itself is never written to |
| Stack | TypeScript, Fastify, Next.js, PostgreSQL 16 | Node.js built-ins only, plain JS SPA, SQLite (`node:sqlite`) |
| Database | PostgreSQL databases named `veyra_sales*` | SQLite file `data/tracker.db` under Desk's `DATA_DIR` |
| Identity / auth | Own `users`, `sessions`, Argon2id, own roles | Own users, scrypt, own roles |
| Config | `.env` with VEYRA Sales variables only | Desk's own env (`PORT`, `DATA_DIR`, …) |
| CI / deploy | `.github/workflows/ci.yml` in veyra-sales; AWS ap-south-1 (planned) | Desk's own (`deploy/windows`, `deploy/linux`) |

## Rules

1. Nothing in VEYRA Sales reads, writes, imports, connects to or executes anything from Desk: no shared code, packages, database, credentials, SSO, navigation or runtime calls.
2. Desk files are never modified, moved, formatted, migrated, seeded, upgraded or run. Desk's `data/tracker.db` is not opened.
3. Useful Desk patterns (UI conventions, validation, error handling, security practices) are re-implemented inside VEYRA Sales. Desk is not changed to suit Sales.
4. VEYRA Hub, shared login and cross-app integration are deferred. VEYRA Sales keeps only low-cost conventions that make later integration possible (UUID ids, versioned REST API, documented interfaces, an `AuthProvider` interface). The files in `docs/integration-contracts/` are *future-facing notes*, not present-day dependencies or work items.

## Safety controls

| Risk | Control |
|---|---|
| A script touches another app's database | `database/scripts/migrator.ts` `resetDatabase` refuses any database not named `veyra_sales*` and refuses `NODE_ENV=production` (test DB-BND-001). Migrations only run against `DATABASE_OWNER_URL` (PostgreSQL); Desk uses SQLite files, which no Sales tool opens |
| A command runs in the wrong folder | All Sales commands are run from `/home/user/veyra-sales`; repository scripts use paths relative to the repo only |
| Desk files edited by mistake | Desk is inspected only via a read-only scratch copy; the uploaded snapshot and Desk's real location are never targets of any write |
| Accidental coupling in code | No Desk paths, packages or URLs appear in the Sales codebase; reviewers check imports and env vars against this document |

## Desk reference notes (from the read-only inspection)

- Security practices worth matching in Sales: per-username and per-IP login throttling (Sales currently throttles per IP only), session revocation on password reset or deactivation, strict Content-Security-Policy, CSV formula-injection protection on exports, author-name snapshots in history.
- Design language: neutral greys, blue brand accent (`#2a5bdb`), 10px radius, light and dark themes. VEYRA Sales keeps its own product accent (teal) per the brand rules, and can align neutrals and add a dark theme later.
- Desk uses integer ids and `{ "error": "message" }` responses; Sales uses UUIDs and its own error envelope. Neither app needs to change for the other.
