# Performance report (Phase 7c)

Status: **measured on a development container, not on AWS.** The numbers below show how the
application behaves with a realistic year of data for one busy organization and which queries were
fixed. They are not a capacity guarantee for production: repeat the load test on staging (same RDS
and Fargate sizes as production) before go-live, and record the results here.

Measured on 16 December 2026, commit of the Phase 7c pull request.

## Environment

| Item | Value |
|---|---|
| Machine | Shared cloud container, 4 vCPU, 15 GB RAM; API, PostgreSQL and the load generator on the same machine |
| Database | PostgreSQL 16.15, default settings, forced row-level security, app role `veyra_app` (NOBYPASSRLS) |
| API | `src/server.ts` through tsx (no build step), `NODE_ENV=test`, pool of 10 connections, rate limits raised for the test, background jobs off |
| Load generator | autocannon 8, keep-alive HTTP, signed-in session cookies |

The API, database and load generator compete for the same 4 CPUs, so throughput at 10 concurrent
users is lower than separate machines would give. Latency at 1 user is the better guide to what a
person sees.

## Dataset

Built entirely through the public API by `apps/api/test/perf/seed-volume.ts`, so every record went
through validation, numbering, tax calculation and audit logging. 5 organizations; the measured one
(`perf-main`) has an owner and 5 sales reps.

| Records (measured organization) | Count |
|---|---|
| Leads | 20,000 (CSV import) |
| Companies, each with an address and a contact | 2,000 (plus 200 in 4 other organizations) |
| Products | 200 |
| Deals | 2,000 |
| Activities | 5,000 |
| Quotations | 500 |
| Invoices issued 1 January to 30 November 2026 | 3,000 (2,000 paid, 1,000 open) |
| Payments | 2,000 |
| Audit log entries (database) | 42,435 |
| Database size | 87 MB |

Reproduce:

```sh
cd apps/api
TEST_DATABASE_OWNER_URL=postgres://postgres@localhost:5432/postgres npx tsx test/perf/seed-volume.ts   # about 5 minutes
TEST_DATABASE_OWNER_URL=postgres://postgres@localhost:5432/postgres npx tsx test/perf/load-test.ts     # 10 users, 10 s each
PERF_CONNECTIONS=1 PERF_SECONDS=5 TEST_DATABASE_OWNER_URL=... npx tsx test/perf/load-test.ts            # 1 user
```

`PERF_SCALE=0.01` builds a 1% dataset for a quick check.

## Problems found and fixed

### 1. Duplicate checks could not use indexes under row-level security

Every lead created or imported is checked for an open lead or contact with the same email and an
open lead with the same phone. With forced row-level security PostgreSQL only uses a condition as an
index condition when its operator is LEAKPROOF; the `citext` "=" operator is not, so
`email = $1` read every lead of the organization, and `leads.phone` had no index at all. Each import
row cost about 18 ms at 20,000 leads and kept growing with the table.

Fix (migration `0011_performance`): the API compares `email::text = $1` (a binary cast; text "=" is
leakproof) with the already lower-cased address, served by expression indexes on
`(organization_id, (email::text))` for leads and contacts; a new `(organization_id, phone)` index on
leads; and CHECK constraints so stored emails are always lower case, which keeps the text comparison
exactly as strict as the case-insensitive one. Tests DB-PERF-001 and DB-PERF-002 hold this in place.

| Lead import, dry run of 1,000 new rows against 20,000 leads | Before | After |
|---|---|---|
| Three runs | 18.3 s, 17.9 s, 18.0 s | 0.41 s, 0.40 s, 0.38 s |

A dry run performs every validation and duplicate check without writing, so it can be repeated.
Seeding the 20,000 leads (real imports, 1,000 per call) slowed from about 6 s to over 12 s per call
before the fix for the same reason.

### 2. List pages sorted the whole table

Every list screen pages newest first by `(created_at, id)`, but no table had an index in that
order, so each page read and sorted all of the organization's rows. Migration `0011_performance`
adds `(organization_id, created_at DESC, id DESC)` to leads, contacts, companies, deals, activities,
quotations, sales orders, products, invoices, payments, credit notes and subscriptions. Test
DB-PERF-003 checks the plans.

| Owner's leads list, first page of 50 (20,000 leads) | Before | After |
|---|---|---|
| Query (EXPLAIN ANALYZE as the app role) | 14.3 ms, sequential scan and sort | 0.08 ms, index scan |
| API at 1 user, median | 23 ms | 2 ms |
| API at 10 users, throughput | 164 requests/s | 891 requests/s |

## Results after the fixes

Median (p50), 90th and 99th percentile latency in milliseconds. No request failed or returned an
error status in either run.

| Screen or request | 1 user p50 / p90 / p99 | 10 users p50 / p90 / p99 | 10 users req/s |
|---|---|---|---|
| Leads list (50) | 2 / 3 / 5 | 9 / 18 / 31 | 891 |
| Leads search | 37 / 39 / 44 | 91 / 117 / 140 | 106 |
| Leads list, sales rep (own records) | 1 / 2 / 4 | 6 / 14 / 26 | 1,209 |
| Companies list (50) | 2 / 3 / 5 | 11 / 19 / 31 | 804 |
| Company overview | 5 / 5 / 7 | 18 / 26 / 34 | 515 |
| Deals list (50) | 3 / 3 / 5 | 12 / 20 / 32 | 745 |
| Pipeline board | 11 / 12 / 13 | 37 / 50 / 64 | 259 |
| Activities list (50) | 2 / 3 / 4 | 11 / 19 / 31 | 816 |
| Invoices list (50) | 5 / 6 / 8 | 22 / 35 / 54 | 411 |
| Invoice detail | 6 / 7 / 9 | 21 / 28 / 35 | 456 |
| Payments list (50) | 2 / 3 / 5 | 9 / 17 / 29 | 950 |
| Receivables ageing | 36 / 39 / 47 | 193 / 263 / 338 | 51 |
| Dashboard, owner | 35 / 38 / 44 | 95 / 118 / 156 | 105 |
| Dashboard, sales rep | 10 / 11 / 13 | 32 / 40 / 50 | 306 |
| Report: invoice register (year) | 40 / 43 / 51 | 345 / 509 / 712 | 27 |
| Report: pipeline | 5 / 5 / 7 | 17 / 27 / 41 | 512 |
| Report: customer revenue (year) | 34 / 35 / 42 | 209 / 313 / 389 | 45 |
| Report: ageing | 40 / 43 / 52 | 267 / 388 / 483 | 35 |
| Unread notifications count | 1 / 1 / 2 | 5 / 13 / 26 | 1,459 |
| Invoice totals preview (POST) | 3 / 4 / 6 | 13 / 18 / 28 | 728 |
| Lead import dry run, 1,000 rows | about 400 ms per call | | |

## Reading the results

- Everyday screens (lists, detail pages, the board, previews) answer in under 15 ms for one user and
  under 65 ms at the 99th percentile with 10 users hitting them continuously, which is far more load
  than 10 real people produce.
- The heavier screens are the year-long reports, receivables ageing and the owner dashboard: about
  35 to 40 ms for one user. They work over every invoice of the period (3,000 here), and most of
  their time is in the API computing balances with decimal arithmetic, not in the database (the
  ageing query itself takes 12 ms). At 10 simultaneous report requests they queue for CPU on this
  shared container (p99 up to 712 ms). This is acceptable for reports; if production data grows to
  tens of thousands of invoices a year, the next steps are a summary table for invoice balances and
  running reports on a read replica.
- Leads search uses `ILIKE '%text%'` over names, email, phone, company and number, which reads every
  lead of the organization (37 ms at 20,000). A trigram index (`pg_trgm`) is the fix when an
  organization passes roughly 100,000 leads; it was not added now because it slows every write and
  the current time is acceptable.
- Row-level security costs little once conditions are indexable: the sales rep's own-records list
  is the fastest screen.

## Not measured here

- Production hardware (RDS, Fargate, network between them, TLS at the load balancer).
- The web application's page rendering; these figures are for the API that each page calls.
- Background jobs (email sending, reminders, automation) under load.
- More than one API instance, and connection pooling through RDS Proxy.
