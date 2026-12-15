# Catalogue module

Products and services, product categories, tax categories with effective-dated GST rates, and price lists.

- Public API: `index.ts` (`resolveTaxCategory`, `priceFor`, `loadProduct`, `seedSalesDefaults`, services).
- `seedSalesDefaults` is a `TenantInitializer`: new organizations get sales settings and the default GST categories (rates effective 22 Sep 2025, flagged [Verify] until a CA confirms them).
- Cost price is removed from responses unless the caller has `product:read_cost`.
- No inventory: stock is out of scope for VEYRA Sales.

Tests: `apps/api/test/sales.test.ts` (SAL-CAT, SAL-PL), `database/tests/sales-schema.test.ts`.
