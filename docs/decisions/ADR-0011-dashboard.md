# ADR-0011: Role-aware dashboard

Status: Accepted (16 Dec 2026), Phase 6b.

## Context

Spec §4.1 (Module A) asks for a unified sales and revenue dashboard:
- sales metrics;
- billing metrics;
- an action center: follow-ups due today and overdue, deals without upcoming activities, quotations awaiting a response, deals with no recent activity, invoices approaching their due date, overdue invoices and recently won deals.

Users filter by date, team, owner and pipeline, and see only data they are allowed to access. The product principles say dashboards must show what needs attention and what to do next, not just numbers. Until now the dashboard showed only the setup checklist, the user's own activities and the pipeline total.

## Decisions

1. **One endpoint, blocks by permission.** `GET /dashboard` returns `leads`, `deals`, `invoices` and six `actions` lists. Each block is `null` when the caller lacks its read permission:
   - leads need `lead:read`;
   - deals and the three deal lists need `deal:read`;
   - quotations awaiting response need `quotation:read`;
   - invoices and the two invoice lists need `invoice:read`.

   The dashboard does not need `report:read`, so a billing executive, who has no reports, still gets a billing dashboard. The web app shows only the blocks that come back.

2. **Record scope first, filters second.** Every block is limited by the caller's own, team or all scope (`ownersFor` and `ownerFilter`), and the owner, team and pipeline filters only narrow it further. A sales rep who asks for another rep's records gets nothing back, not an error.

3. **Two kinds of figures.**
   - *Period figures* use the chosen dates, in the organization's timezone: new leads, conversion, deals won and lost, win rate, sales cycle, average deal size, invoices issued, invoiced and collected.
   - *Today figures* ignore the dates: total and qualified leads, open deals, pipeline and weighted value, outstanding and overdue amounts, and every action list.

   The screen says which is which. The default period is the 1st of this month to today. Presets (this month, last month, this quarter, this year) are counted from the organization's today, which the API returns, never from the browser's clock.

4. **Definitions.**
   - Lead conversion: of the leads created in the period, the share converted.
   - Win rate: won ÷ (won + lost), counting deals closed in the period.
   - Sales cycle: average days from creating a deal to winning it.
   - Average deal size: won value ÷ won deals, per currency.
   - Invoice status counts: invoices issued in the period, by their status today, with void ones left out. "Unpaid" means nothing paid yet; "overdue" is a subset of unpaid and partly paid.
   - Collected: payment allocations in the period, net of reversals, on visible invoices.

5. **Action lists.** Each list returns a count and the first 5 items, every item linking to its record:
   - Deals without a next step: open deals with no open task, call, meeting or follow-up.
   - Deals going quiet: open deals with no activity created or completed, and no stage move, for **14 days**.
   - Recently won: deals won in the last **7 days**.
   - Quotations awaiting answer: sent and still valid, soonest expiry first.
   - Invoices due soon: balance due within **7 days**.
   - Overdue invoices: oldest due date first, with days overdue.

   The thresholds are constants returned in `thresholds` so the screen can explain them. Phase 6c can make them organization settings. The user's own overdue and due-today follow-ups keep using the existing activity endpoints.

6. **Money.** Amounts are decimal strings per currency, rounded to the currency's minor units, and never added across currencies.

## Consequences

- One request loads the dashboard: about ten indexed queries per call, computed live. If large organizations need it, Phase 7 can add caching or pre-aggregation behind the same response.
- No charts yet: the tiles link to the matching report (ADR-0010) for detail.
