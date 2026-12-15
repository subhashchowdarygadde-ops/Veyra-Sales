# ADR-0006: Global-first localization, currency and tax

Status: Accepted (15 Dec 2026, approved by the product owner)

Supersedes the India-first assumptions in `docs/BLUEPRINT.md` §2, §3 and §16 and the "INR only at launch" assumption. Full brief: "VEYRA Sales: Global-first brief and change plan" (Claude Doc shared with the product owner).

## Context

VEYRA Sales was designed India-first: INR, GST, GSTIN, Indian states, April financial year and Indian number formatting were built into the schema and UI. The product owner changed the target to startups and mid-size B2B businesses in India, the UAE and GCC, the UK, Europe, the US and Southeast Asia, selling domestically and across borders.

## Decisions

1. **Country packs.** Country-specific rules live in `packages/country-packs`: tax ID types and validators, address format (region list, postal code pattern), default currency, locale, timezone, financial year, tax regime and default tax categories, invoice title and mandatory fields, document-number limits and payment methods. MVP packs: IN, AE, GB, US, plus a generic pack for every other country. A new country is a new pack plus seed data, not a schema change.
2. **Tax engine with regimes.** `packages/money` resolves tax components through one function per regime: `in_gst` (CGST+SGST/UTGST or IGST, cess, SEZ and export), `vat` (standard VAT/GST with standard, zero-rated, exempt, out-of-scope and reverse-charge treatments), `us_sales_tax` (manually configured jurisdiction rates), and `none`. The document calculation engine stays one code path for all regimes. Each line keeps a snapshot of its components.
3. **Currency per document.** Every money-bearing document carries its own ISO 4217 currency. The organization has a base currency set at onboarding. Amounts round to the currency's minor units (0, 2 or 3). Unit prices and rates are stored with 4 decimals. A document may record a user-entered exchange rate to the base currency. Payments are recorded in the invoice currency. Receivables and reports group by currency and never convert silently.
4. **Tax in the reporting currency.** Where the regime requires the tax total in local currency (UK VAT in sterling, UAE VAT in AED), a document in another currency must carry an exchange rate and the document shows the tax total converted.
5. **Localization.** Organizations (and later users) have country, locale, timezone, date format and financial-year start. Formatting uses `Intl` with the organization locale and the document currency. The UI moves to message catalogues; English is the only shipped language.
6. **Parties.** Seller tax registrations and customer tax identifiers are generic typed records. Addresses use ISO 3166-1 country plus ISO 3166-2 region where the pack defines one. Phones are stored in E.164 (libphonenumber-js).
7. **Numbering.** Document series use a token pattern (prefix, year, financial year, month, sequence) and a reset rule. The 16-character GST limit applies only under the India pack.
8. **Migration.** Existing organizations are migrated as India with INR; recomputing every existing document after migration must give identical totals (test gate).
9. **Hosting unchanged.** AWS ap-south-1. Organizations get a `data_region` field so another region can be added later without redesign.

## Out of scope (designed for, not built)

Multiple legal entities per organization; government e-invoicing (India IRN, ZATCA, UAE, EU ViDA, MyInvois); automatic US sales-tax lookup; exchange-rate feeds and FX gain/loss; languages other than English and right-to-left layout; data residency outside Mumbai.

## Consequences

The GST-specific columns (`gst_rate`, `cess_rate`, `gstin`, `gst_treatment`, `place_of_supply`, `supply_type`) are replaced by generic structures in migration 0005. Country rules must be reviewed by a local adviser before customers in that country rely on them; no compliance claims are made without that review.
