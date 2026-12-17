# Customer-to-cash benchmark

Last updated: 17 December 2026. Sources: `COMPETITOR_SOURCE_REGISTER.md`.

## 1. Test scenario (fictional)

**Seller:** Kestrel Industrial Supplies Pvt. Ltd., Pune, Maharashtra (GSTIN registered in Maharashtra), 12 users: 6 sales reps, 1 sales manager, 2 finance staff, 1 owner, 2 operations.
**Buyer:** Aravali Packaging LLP, Jaipur, Rajasthan (inter-state supply, so IGST).
**Deal:** 4 packaging-line conveyor units at ₹1,20,000 each (HSN goods, 18% GST), plus an annual maintenance contract at ₹60,000 per year (SAC service, 18%), 5% discount on the units, 50% advance and 50% on delivery.

**Journey:** Lead → Qualification → Deal → Quotation → Approval (internal discount approval, then customer acceptance) → Sales order → Invoice (advance, then balance) → Payment (one online, one bank transfer) → Reconciliation → Customer statement. The maintenance contract becomes a yearly recurring invoice.

## 2. Method and limits

- **VEYRA** was measured from the repository's browser tests, which drive the real production build through this journey (E2E-003 lead to won deal, E2E-005 deal to quotation to customer acceptance to sales order, E2E-006 order to invoice to part payment to credit note to paid and statement, E2E-PAY-001/002 online payment, E2E-SUB-001 recurring). All 18 browser tests were re-run and passed on 17 Dec 2026 (V02). "Actions" counts button presses and links in those scripts, excluding typing into fields.
- **Competitors** were assessed from official documentation only (see register). No trial accounts were opened, because that needs the product owner's approval. So competitor **screen and step counts are "not measured"**; we do not estimate them. To complete this benchmark, approve trial accounts (decision 10 in `MARKET_GAP_ANALYSIS.md`) and run the same scenario in each product with a stopwatch and click counter.

## 3. VEYRA Sales: measured journey

| Stage | Native? | Separate product / integration | Screens | Actions | Customer and product data reused | Transaction data consistent | Audit history | Tier restriction | Known limitations |
|---|---|---|---|---|---|---|---|---|---|
| Lead | Yes (Verified) | No | Leads list + dialog | 3 | Duplicate check on create | — | Audit log + timeline | None (no plans yet) | Fixed lead statuses; no custom fields |
| Qualification | Yes (Verified) | No | Lead page | 3 | — | — | Activity timeline | — | No scoring |
| Deal | Yes (Verified) | No | Convert dialog | 3 (incl. duplicate-warning confirm) | Conversion creates company, contact and deal from the lead in one step | Stage history kept | `deal_stage_history`, audit | — | Multi-currency deals not converted |
| Quotation | Yes (Verified) | No | Deal page, quotation builder, quotation page | 7 | Deal products flow into the quotation; GST derived from place of supply | Versioned; totals from the shared money engine | Document history | — | One PDF layout |
| Approval (internal) | **No (Not Started)** | — | — | — | — | — | — | — | No discount approval; a rep can send any discount their role allows |
| Approval (customer) | Yes (Verified) | No | Public quotation page or portal | 2 | — | Accepted version locked | Accepted-by name and time in history | — | Typed-name acceptance, no e-signature |
| Sales order | Yes (Verified) | No | Quotation page, sales order page | 3 | Lines copied from the accepted version | Same lines and totals | Document history | — | — |
| Invoice | Yes (Verified) | No | Sales order page, invoice page | 3 | From order or quotation | Issued invoice immutable (DB-enforced); corrections by credit note or void + replacement | Append-only ledger | — | No IRN e-invoice or e-way bill; no milestone (50/50) split helper |
| Payment | Yes (Verified manual; Testing online) | Seller's own Stripe or Razorpay account | Invoice page dialog, or customer link/portal | 2 (manual) | Customer and invoice preselected | Allocation, credit balance, idempotent | Ledger + audit | — | Online gateways verified only against local stand-ins |
| Reconciliation | Partly: online payments settle automatically from signed webhooks (Testing); manual allocation (Verified) | No | Online payments page | 0 for online | — | Duplicate webhooks ignored | Webhook log | — | **No bank statement reconciliation** |
| Customer statement | Yes (Verified) | No | Company page, statement | 2 | — | Built from the ledger | — | — | — |
| Recurring maintenance | Yes (Verified) | No | Subscription page | Plan + subscription ≈ 4 | Same customer and product | One invoice per period (unique index) | Subscription history | — | Invoices are generated and sent; no automatic card or mandate charge |
| **Total** | 10 of 11 stages native | **0 integrations** | ≈ 9 distinct screens | ≈ 28 actions | **No re-typing of customer, GSTIN or product data** | One database, one money engine | Throughout | — | Internal approval, IRN, bank reconciliation |

## 4. Competitors: what each stage needs (documentation-based)

Legend: **N** native in the product · **A** separate paid product or add-on · **I** third-party integration · **NS** not stated in sources read. Screens and steps: **not measured** for every competitor (see §2).

| Stage | HubSpot | Zoho (CRM + Books) | Pipedrive | Freshsales | Salesforce |
|---|---|---|---|---|---|
| Lead | N, Sales Hub (S01) | N, Zoho CRM (S17) | N (S07) | N (S12) | N (S23) |
| Qualification | N; scoring Pro+ (S01) | N | N | N; scoring Pro+ (S12) | N |
| Deal | N | N | N | N | N |
| Quotation | A: Revenue Hub Pro/Ent seat (S05) | N in CRM Pro+ **or** Books estimate via Zoho Finance (S17, S20) | A below Premium (Smart Docs) (S08) | A: CPQ / Branded documents $19/user (S12, S13) | N: Pro Suite "sales quoting" (S23); quote PDF templates (S25) |
| Approval (internal) | A: standard approvers Revenue Hub Pro; advanced Ent (S03, S05) | N: approval processes on paid editions (S16, S18) | NS | NS | NS (not verified) |
| Approval (customer) | A: e-signature 25/50 per user per month (S03) | NS | N: e-signature Premium+ (S07) | NS | NS |
| Sales order | NS | N: CRM inventory Pro+, or Books (S17, S19) | NS | NS | NS (Orders not verified) |
| Invoice | A: Revenue Hub (S03) | A: Zoho Books (S19) | I: invoice created in third-party app from the deal (S10) | I: QuickBooks, one-way (S14) | A: Revenue Cloud Billing (S24) |
| Payment | A: HubSpot payments (US/UK/CA) or Stripe (S02) | A: Books (S19) | I | I | A (S24) |
| Reconciliation | NS | A: Books bank reconciliation (S19) | I | I | A: "processing gateway settlements" (S24) |
| Customer statement | NS | A: Books | I | I | NS |
| Recurring | A: subscriptions (S04) | A: Zoho Billing Premium (S22) | I | I | A (S24) |

## 5. Information flow and duplicate-entry risk

| Vendor | Where the customer record lives | Duplicate-entry or consistency risk documented by the vendor |
|---|---|---|
| HubSpot | One CRM record; Revenue Hub objects on the same platform | Low structurally. Cost and seat risk instead: quote creation needs a Revenue Hub seat (S05) |
| Zoho | CRM account and Books customer are separate records linked by sync | Vendor states CRM-native and Books-synced transactions are "two separate sets of transactions" (S20): a team must choose one path or reconcile two |
| Pipedrive | CRM record; invoice in the external app | Invoice status returns to the deal (S10); invoice detail, payments and receivables live in the other app |
| Freshsales | CRM record; invoices in QuickBooks | One-way sync; invoices appear only for contacts who are already QuickBooks customers (S14), so the customer must exist in both |
| Salesforce | One platform; Billing licensed separately | Low structurally; cost and configuration effort instead (S24) |
| **VEYRA** | One record from lead to statement | Lowest in this set, **as measured for VEYRA only**: no re-typing in the E2E journey. Competitor re-typing is not measured |

## 6. Findings

1. **VEYRA's real lead is structural, not cosmetic.** It is the only product here whose documented quote-to-cash path stays in one product at one price without an add-on, seat or integration (supported by §4 and V02). This is the claim to market, and it is verifiable.
2. **VEYRA's journey has three missing stages:** internal approval, bank reconciliation and statutory e-invoicing (IRN). Zoho Books covers the last two natively (S19, S21); Zoho CRM and HubSpot cover approval (S16, S03).
3. **No claim about "fewer clicks than competitor X" is supported yet.** Run the scenario hands-on in each product before making any speed claim.
