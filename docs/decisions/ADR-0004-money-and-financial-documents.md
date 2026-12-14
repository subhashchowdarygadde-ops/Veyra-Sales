# ADR-0004: Money representation and immutable financial documents

Status: Proposed (14 Dec 2026)

**Decision.** NUMERIC columns, decimal library in code, decimal strings in APIs; one pure calculation engine (`packages/money`) used by quotations, orders, invoices, credit/debit notes and subscriptions; issued documents immutable (DB trigger + service checks) with snapshots of customer, address, tax and line data; corrections via credit/debit notes or void + replacement; payments and allocations as a separate ledger; invoice "overdue" derived, not stored. Details in `docs/finance/calculation-rules-and-gst.md`.

**Options considered.** Integer minor units (paise) in BIGINT: rejected because unit prices need 4 decimals and tax-inclusive back-calculation; floats: forbidden.

**Trade-offs.** Decimal arithmetic is slower than integers (negligible at our volumes).
