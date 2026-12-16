# Automation module

Notifications for the team and the built-in workflow rules (Phase 6c, ADR-0012, migration `0009_automation`).

- Public API: `index.ts`. It depends on `billing` (`queueEmail`, `formatAmountWithCode`), `catalogue` (`orgToday`), `crm` (paging helpers) and `organization` (permissions). Nothing depends on it except `app.ts` and `jobs.ts`.
- `domain/rules.ts`: the 9 rules, with their defaults, kinds and recipients, plus the outbox event types each event rule handles.
- `application/automation-service.ts`:
  - `rules` and `updateRule` (settings; `org:manage` to change; audited).
  - `runDue` (every organization) and `runForOrg` (one): new outbox events first, recorded in `outbox_consumptions`, then the scheduled checks. Every notification is inserted with a dedupe key (`ON CONFLICT DO NOTHING`) and skips the actor.
- `application/notification-service.ts`: the signed-in member's own list, unread count, mark read, mark all read.
- `presentation/routes.ts`: `/notifications*` and `/automation/*`.
- Rules that must not be broken:
  - One situation notifies a person once (dedupe key).
  - Never notify the person who acted.
  - Never show anyone another member's notifications.
  - Mark old or disabled events as handled without notifying.

Tests: `database/tests/automation-schema.test.ts`, `apps/api/test/automation.test.ts`, `apps/web/tests/automation.spec.ts`.
