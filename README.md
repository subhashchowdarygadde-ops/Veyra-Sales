# VEYRA Sales

**CRM, Sales and Billing Platform**, part of the VEYRA ecosystem.

VEYRA Sales takes Indian B2B businesses from lead to deal to GST-correct quotation, invoice and reconciled payment in one connected product.

> Status: Phase 1 (platform foundation) in progress. See [DEVELOPMENT_PROGRESS.md](DEVELOPMENT_PROGRESS.md).

## Start here

- Product and architecture blueprint: [docs/BLUEPRINT.md](docs/BLUEPRINT.md)
- Competitor analysis: [docs/product/competitor-analysis.md](docs/product/competitor-analysis.md)
- Money, calculation and GST rules: [docs/finance/calculation-rules-and-gst.md](docs/finance/calculation-rules-and-gst.md)
- Ecosystem integration contracts: [docs/integration-contracts/](docs/integration-contracts/)
- Architecture decisions: [docs/decisions/](docs/decisions/)
- Developer guide: [docs/onboarding/DEVELOPER-GUIDE.md](docs/onboarding/DEVELOPER-GUIDE.md)

## Repository layout

| Path                 | What lives there                                                               |
| -------------------- | ------------------------------------------------------------------------------ |
| `apps/api`           | HTTP API (Fastify, TypeScript), organised by business module                   |
| `apps/web`           | Web app (Next.js)                                                              |
| `packages/money`     | Decimal money, document calculation engine, GST component resolution           |
| `packages/contracts` | Shared request/response schemas (Zod)                                          |
| `database`           | SQL migrations, RLS policies, database tests                                   |
| `docs`               | Product, architecture, finance, security, testing and onboarding documentation |

## Quick start

Requirements: Node 22+, pnpm 10, PostgreSQL 16.

```bash
pnpm install
cp .env.example .env          # adjust values
pnpm db:migrate               # needs DATABASE_OWNER_URL
pnpm test
```
