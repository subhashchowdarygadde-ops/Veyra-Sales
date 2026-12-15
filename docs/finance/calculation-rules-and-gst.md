# VEYRA Sales: Money, Calculation Rules and Tax Design

Status: Phase 0 draft, 14 Dec 2026. Items marked **[PO decision]** need product-owner confirmation before Phase 4. Items marked **[Verify]** must be re-checked against the official source before statutory features ship. VEYRA does not claim GST compliance until the checklist in §9 is signed off.

## 1. Money representation

| Concept | Storage | Notes |
|---|---|---|
| Monetary amounts (line totals, tax, document totals, payments) | `NUMERIC(18,2)` | INR has 2 minor units. Currency precision comes from a `currencies` table (`minor_units`), so the engine is not INR-only. |
| Unit price | `NUMERIC(18,4)` | Allows per-unit prices like ₹0.3750. Line totals are rounded to currency precision. |
| Quantity | `NUMERIC(18,4)` | Supports hours, kg, etc. |
| Tax and discount rates | `NUMERIC(7,4)` (percent, e.g. `18.0000`) | |
| API representation | Decimal **strings** (`"1180.00"`) plus `currency` (ISO 4217) | Never JSON floats. |
| Application code | A decimal library (e.g. `decimal.js` in TypeScript) | Floating-point arithmetic on money is forbidden and lint-checked. |

Rounding mode: **ROUND_HALF_UP** at currency precision, applied at the points listed in §3. **[PO decision]** Indian practice and the IRP schema work at line level; we default to line-level tax rounding.

## 2. Line item inputs

Each quotation, sales-order, invoice, credit-note and debit-note line carries:
`quantity`, `unit_price`, `price_includes_tax` (bool, document-level), `line_discount` (`{type: percent|amount, value}`), `tax_category_id` → resolved to tax components, `hsn_sac`, `uqc` (unit), and snapshot fields (description, name) copied at issue.

## 2b. Tax regimes (Global foundation, ADR-0006)

Tax components for a line come from `resolveTax` in `packages/money/src/tax.ts`. The regime is the seller organization's; rates always come from the organization's tax categories. Every regime feeds the same calculation engine (§3, §4), so rounding and totals behave identically.

| Regime | Used by | Input | Components produced |
|---|---|---|---|
| `in_gst` | India pack | category rate `GST` (+ optional `CESS`), supplier state, place of supply, supply type | CGST + SGST/UTGST (intra-state) or IGST (inter-state, SEZ, export with payment); none under LUT, exempt, nil-rated or non-GST (§5) |
| `vat` | UAE, UK, generic pack | category rate (usually `VAT`), document treatment | the configured rate (`standard`); the same code at 0 % (`zero_rated` category or supply); nothing with a note (`reverse_charge`, `out_of_scope`); nothing (`exempt` / `out_of_scope` category) |
| `us_sales_tax` | US pack | the document's jurisdiction rate (for example `STATE` 6.25 + `CITY` 2), customer exemption | the jurisdiction components on taxable categories; nothing when the customer is exempt or the category is non-taxable |
| `none` | sellers not registered for tax | | nothing |

Category kinds are regime-neutral: `taxable`, `zero_rated`, `exempt`, `out_of_scope`. India's "nil rated" and "non-GST" map to `zero_rated` and `out_of_scope` and keep a `reporting_code` for GST returns.

**Currency precision.** Amounts round to the document currency's ISO 4217 minor units (`packages/money/src/currency.ts`): 0 for JPY, KRW, VND; 3 for KWD, BHD, OMR, JOD; 2 otherwise. Unit prices and rates keep 4 decimals.

**Tax in the reporting currency.** Where the seller's pack names a tax reporting currency (UK: GBP, VAT Notice 700/21; UAE: AED, VAT Executive Regulation Art. 59) and the document is in another currency, the document must carry an exchange rate and shows the tax total converted with `convertAmount` (half-up to the reporting currency's minor units).

**Rates shipped as seed data** (editable per organization, **[Verify]** with an adviser in each country before relying on them): India 0/5/18/40 % (from 22 Sep 2025); UAE 5 % standard, zero-rated, exempt; UK 20 % standard, 5 % reduced, zero-rated, exempt, outside the scope; US: no rates (each organization configures its jurisdiction rates); other countries: zero-rated and exempt only, the standard rate is entered at onboarding.

## 3. Calculation order (tax-exclusive pricing)

For each line *i*:

1. `gross_i = round(quantity_i × unit_price_i)`
2. `line_discount_i = round(gross_i × pct/100)` or the fixed amount (capped at `gross_i`)
3. `net_i = gross_i − line_discount_i`

Document-level discount (optional, **before tax**):

4. If percent: `doc_disc_i = round(net_i × pct/100)` per line.
   If fixed amount *D*: allocate pro-rata to `net_i` with **largest-remainder** so Σ `doc_disc_i` = *D* exactly.
5. `taxable_i = net_i − doc_disc_i`

Tax per component *c* on line *i*:

6. `tax_i,c = round(taxable_i × rate_c / 100)`

Document totals:

7. `subtotal = Σ gross_i`, `total_discount = Σ (line_discount_i + doc_disc_i)`, `taxable_total = Σ taxable_i`
8. `tax_total_c = Σ_i tax_i,c` (per component: CGST, SGST/UTGST, IGST, cess)
9. `pre_round_total = taxable_total + Σ_c tax_total_c`
10. Optional **round-off** to the nearest rupee **[PO decision: on by default for INR?]**: `round_off = round_to_integer(pre_round_total) − pre_round_total`, stored as its own field; `grand_total = pre_round_total + round_off`.

## 4. Tax-inclusive pricing

When `price_includes_tax = true`, the entered line amount (after line and document discounts, steps 1–5 applied to the inclusive amount) is the inclusive value *V*:

- `R = Σ rate_c` for the line
- `taxable_i = round(V / (1 + R/100))`
- Component taxes are computed as in step 6 from `taxable_i`; any 0.01 residual between `V` and `taxable_i + Σ tax` is absorbed into the **largest** component so the line total equals *V*. This residual rule is documented and unit-tested.

## 5. GST component selection

Inputs: supplier GSTIN state (from the issuing organization's registration), **place of supply** state, recipient type, supply type.

| Situation | Components |
|---|---|
| Supplier state = place of supply, state | CGST (rate/2) + SGST (rate/2) |
| Supplier state = place of supply, union territory without legislature | CGST (rate/2) + UTGST (rate/2) |
| Supplier state ≠ place of supply | IGST (full rate) |
| Supply to SEZ unit/developer | IGST, or zero-rated under LUT (no tax charged, LUT reference recorded) |
| Export | IGST or zero-rated under LUT; place of supply stored as code 96 "Foreign country" (e-invoice convention) **[Verify]** |
| Compensation cess applicable | Cess component added per tax category |
| Reverse charge | Tax shown, `reverse_charge = true`, tax not added to amount payable |
| Exempt / nil-rated / non-GST | Zero components, category recorded for reporting |

Place-of-supply defaults **[Verify against IGST Act ss.10 and 12–13]**:
- Goods: the delivery location (shipping address state).
- Services, B2B to a registered recipient: the recipient's registered location (GSTIN state).
- Services, B2C/unregistered: recipient address on record, else supplier location.
- User can override place of supply on a draft with a reason; override is audited.

Rates are **never hardcoded**: `tax_categories` → `tax_components (type, rate, effective_from, effective_to)`. The September 2025 GST rate rationalisation (moving most goods and services to 5% / 18% slabs, with a 40% slab for specific goods) is a good example of why rates are effective-dated data. **[Verify current slabs before seeding defaults.]**

### 5a. How sales documents apply this (implemented in Phase 3)

- **Place of supply** is resolved in this order unless the user picks one: customer GSTIN state, default shipping address state, default billing address state, customer company state, supplier state. Customers outside India get code 96. **[Verify with a CA for goods vs services rules.]**
- **Supply type** defaults from the customer's GST treatment: SEZ → `sez_with_payment`, overseas → `export_with_payment`; the user can switch to the LUT variants (no tax charged).
- **No GST is charged** when the issuing organization has no GST registration, or the line's tax category is exempt, nil-rated or non-GST.
- The **rate** used is the one effective on the document's issue date; the rate and components are copied onto each line so later rate changes never alter a sent quotation.
- Discount eligibility: a product marked not discountable refuses line discounts and is left out of document-discount allocation.

## 6. GST invoice content (CGST Rule 46)

The invoice data model and PDF template carry every Rule 46 particular:
supplier name/address/GSTIN; consecutive serial number unique per financial year (≤16 chars: letters, digits, `-`, `/`); date; recipient name/address/GSTIN or UIN; for unregistered recipients with value ≥ ₹50,000, name, address, delivery address and state name/code; HSN/SAC; description; quantity and UQC; total value; taxable value after discount; rate and amount per tax component; place of supply with state for inter-state supplies; delivery address if different; reverse-charge indicator; signature or digital signature (not required on IRN e-invoices); QR code with IRN for e-invoices.

HSN digits **[Verify]**: 4 digits for AATO up to ₹5 crore, 6 digits above ₹5 crore (B2B). Enforced as a configurable validation rule per organization.

### 6a. How invoices apply this (implemented in Phase 4)

- Supplier, customer, place of supply, HSN/SAC, rates and amounts are snapshotted on the invoice and never change after issue. The PDF prints all of them, the reverse-charge indicator, amount in words, and an authorised-signatory block.
- An unregistered supplier's invoice is titled "INVOICE" with no tax; a registered supplier's is "TAX INVOICE".
- Rule 46(e) **[Verify]**: issuing to an unregistered customer for ₹50,000 or more is refused unless the customer's address and state are on the invoice.
- Not implemented: e-invoice IRN and QR code, e-way bill, delivery address different from billing on the PDF.

## 7. Invoice numbering

- `invoice_sequences(org_id, gstin_registration_id, document_type, financial_year, prefix, next_value, padding)`.
- Number is allocated **only at issue**, never for drafts, inside the same transaction that changes status, using `SELECT … FOR UPDATE` on the sequence row. A unique index on `(org_id, registration_id, document_type, financial_year, number)` is the final guard.
- Financial year: 1 April – 31 March. New series each FY by default. Credit notes and debit notes have their own series.
- Rendered length validated ≤ 16 characters.
- Concurrency test: N parallel issues must produce N distinct, gap-free numbers.

**As implemented (Phase 4):** `record_sequences` rows keyed by organization, kind (`invoice`, `credit_note`, `receipt`) and financial year (or `all` when numbering never resets); the row lock taken by the upsert serialises issuers; `invoices_number_uniq` is the final guard (BIL-CON-001). Prefix and first number come from billing settings; padding is five digits; the rendered number is checked to be ≤ 16 characters. An invoice may not be dated in the future or before the latest issued invoice in its series, so numbers and dates stay in the same order. One series per organization: organizations with several GSTINs share it (limitation).

## 8. Document lifecycles

**Quotation:** Draft → Sent → (Viewed) → Accepted | Rejected | Expired | Cancelled. Revising a Sent quote creates a new `quotation_version`; prior versions are read-only.

**Invoice (stored status):** Draft → Issued → Partially Paid → Paid; Issued/Partially Paid → Void (only if no payments allocated and, for e-invoices, within the IRN cancellation window **[Verify: 24 hours]**; otherwise a credit note is required).
**Overdue** is *derived*, not stored: `status ∈ {Issued, Partially Paid} AND due_date < today(org timezone) AND balance_due > 0`. So a partially paid overdue invoice shows both "Partially paid" and "Overdue" with its balance.

`balance_due = grand_total − Σ payment allocations − Σ credit-note applications` (computed from ledgers; a cached column is allowed only if updated in the same transaction and reconciled by a check job).

Issued invoices are immutable for all financial fields and snapshots (customer name, GSTIN, addresses, place of supply, line descriptions, rates). Corrections go through credit notes (reduce), debit notes (increase), or void + replacement.

**Credit note:** Draft → Issued → (Partially Applied) → Applied | Refunded. References original invoice(s). Its tax is computed with the same engine and the same place of supply as the original. Under CGST s.34 credit notes for a financial year must be issued by the earlier of 30 November of the following FY or the annual return date **[Verify]**; the UI warns and blocks after the configured cut-off.

### 8a. Credit notes as implemented (Phase 4)

- A credit note refers to one issued invoice and uses its place of supply, supply type and each line's original rates.
- Lines are credited by taxable amount or by quantity. Tax on a partial credit is computed with the same engine. When a credit takes everything still left on a line, its tax is the original line tax minus tax already credited, so a full series of credit notes reverses the invoice exactly (FIN-040…043, including tax-inclusive invoices and round-off).
- Draft → Issued (numbered `CN/…`, applied to the invoice by default, any excess stays as credit) → Void (only while nothing is applied or refunded). Remaining credit can be applied to other invoices of the customer or refunded.
- The s.34 time limit is **not enforced yet [Verify]**. Debit notes are deferred.

## 9. Payments and allocation

- `payments` record money received (method, date, amount, reference, gateway refs, status).
- `payment_allocations(payment_id, invoice_id, amount)`; Σ allocations ≤ payment amount; allocation to an invoice ≤ its balance.
- Unallocated remainder = customer credit, visible on Customer 360 and statements.
- Overpayment rule **[PO decision]**: default keeps excess as unallocated credit; refund recorded explicitly.
- Reversal creates a reversing entry, never deletes; allocations are reversed with audit.
- Online payments only become `succeeded` on a verified signed webhook or server-side status fetch; webhook events are deduplicated by provider event id.

As implemented (Phase 4): the overpayment default is "keep as credit"; refunds and reversals are explicit ledger rows; allocations lock the invoices in id order so concurrent payments cannot deadlock or over-settle (BIL-CON-001). Online payments are Phase 5.

### 9a. Receivables, statements and reminders

- Ageing is computed as of any date from ledger dates (allocations, credit applications, reversals, voids, refunds), not from cached balances. Buckets: not yet due, 1–30, 31–60, 61–90, over 90 days past due. Unused customer credit is shown separately and netted in "net receivable".
- Statement: opening balance at the start date, then invoices (debit) and payments, credit notes and refunds (credit) with a running balance. Closing balance = unpaid invoices − unused credit.
- Reminders: offsets in days from the due date (default −3, 1, 7, 15, 30). A daily run sends at most the latest due step per invoice, skips steps on or before the issue date, and a unique index stops a step being sent twice. Each email carries a new customer link.

### 9b. Online payments (Phase 5a, ADR-0007)

- The customer pays the invoice's balance due at the moment the checkout starts, in the invoice currency, converted to the gateway's integer minor units (₹11,800.00 → 1180000; ¥900 → 900). Stripe charges three-decimal currencies only in steps of 0.010; other amounts are refused before any checkout.
- Money is recorded only from the gateway's own record of the checkout, read back through its API: status paid, the amount and currency it reports. The receipt is dated the organization's today, method "online", reference the gateway payment id.
- Allocation: up to the invoice's balance at that moment. If the gateway reports a different amount, or the invoice was paid or voided meanwhile, the full amount received is still recorded, the excess stays as the customer's unallocated credit, and the payment is flagged for review.
- A payment that is still clearing (bank debits) keeps the invoice open and blocks a second checkout until it settles or fails.
- Refunds through the gateway come out of the payment's unallocated amount. To refund money applied to an invoice, first issue a credit note or remove the allocation.

## 10. Statutory checklist before claiming compliance

| Item | Status |
|---|---|
| Rule 46 fields on invoice and PDF | Implemented (except IRN/QR); needs CA review |
| FY-unique numbering ≤16 chars, separate CN/DN series | Implemented for invoices and credit notes; debit notes deferred |
| Place-of-supply rules reviewed by a CA | Not started |
| Current rate slabs seeded from CBIC notifications | Not started |
| E-invoice (IRN) via a GSP/IRP API, 30-day reporting window for AATO ≥ ₹10 crore | P2, needs GSP selection and credentials |
| E-way bill | P2 / out of v1 unless goods-heavy customers |
| Credit-note time limit (s.34) | Not enforced yet |
| Review by a practising Chartered Accountant | Not started |

## Sources

- [CGST Rules, Rule 46 (CBIC)](https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/rules/cgst_rules/active/chapter6/rule46_v1.00.html)
- [E-invoicing rules in 2026 (Tally)](https://tallysolutions.com/business-guides/e-invoicing-compliance-rules-in-2026/)
- [HSN on invoices, CBIC press note (PIB)](https://pib.gov.in/PressReleasePage.aspx?PRID=1708713)
- [GST 2.0 rate structure (Tally)](https://tallysolutions.com/gst/new-gst-rate-structure/)
