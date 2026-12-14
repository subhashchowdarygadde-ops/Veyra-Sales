# VEYRA Sales web app

Next.js (App Router) client for the VEYRA Sales API.

- `src/app/(auth)`: sign in, sign up, accept invitation. `src/app/onboarding`: create organization.
- `src/app/(app)`: signed-in area wrapped in `SessionProvider` + `AppShell` (sidebar). Pages: dashboard, settings/*.
- `src/components/ui`: design-system components (docs/design-system/README.md). `src/components/shell`: app shell.
- `src/lib/api.ts`: API client (envelope, errors, CSRF header). `session.tsx`: current user + permissions. `navigation.ts`: sidebar config.

The browser talks only to the web origin; `/api/v1/*` is proxied to the API (`API_ORIGIN`, read **at build time** by `next.config.ts`). Permissions only decide what the UI shows; the API enforces them.

```bash
pnpm --filter @veyra-sales/web dev          # http://localhost:3000 (API on :4000)
E2E_DATABASE_OWNER_URL=postgres://postgres@localhost:5432/veyra_sales_e2e pnpm --filter @veyra-sales/web e2e
```

Adding a page: create `src/app/(app)/<path>/page.tsx` (client component), load data with `useResource`, submit with `useSubmit`, use `src/components/ui`, and add a navigation entry with its permission in `src/lib/navigation.ts`.
