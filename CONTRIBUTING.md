# Contributing to VEYRA Sales

1. Read `docs/onboarding/DEVELOPER-GUIDE.md`.
2. Branch from `main` (`feature/<short-name>`); open a pull request; CI must pass.
3. Every change that touches business behaviour includes tests and updates the relevant docs (module README, `DEVELOPMENT_PROGRESS.md`, `CHANGELOG.md`, and an ADR for significant decisions).
4. Never weaken or skip a failing test to get green. Never commit secrets.
5. Money: decimal strings and `@veyra-sales/money` only. No JS number arithmetic on amounts.
6. Database: new tenant tables need `organization_id`, composite foreign keys, an RLS policy and a cross-tenant test.
