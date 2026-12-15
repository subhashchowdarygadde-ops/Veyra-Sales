import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, ownerWithOrg, type TestEnv } from "./helpers.js";

/**
 * Global foundation (ADR-0006): the same invoice flow for sellers in the UAE, the UK and the US,
 * document currencies other than the seller's, and currency precision (0 and 3 decimals).
 * India is covered by sales.test.ts and billing.test.ts, whose expected amounts did not change.
 * Every expected amount is worked out by hand in the comments.
 */
let env: TestEnv;
const START = new Date("2026-12-14T09:00:00Z");
beforeAll(async () => {
  env = await createTestEnv("veyra_sales_globaltest_api", { WEB_PUBLIC_URL: "https://sales.example.test" });
});
afterAll(async () => env?.close());
afterEach(() => env.clock.set(START));

type Body = {
  data: any;
  error?: { code: string; message: string; details: { field?: string; code: string; message: string }[] };
};
const body = (res: { json(): unknown }) => res.json() as Body;
type Owner = Awaited<ReturnType<typeof ownerWithOrg>>;

function expectStatus(res: { statusCode: number; body: string }, status: number) {
  if (res.statusCode !== status) throw new Error(`expected ${status}, got ${res.statusCode}: ${res.body}`);
}

let n = 0;
async function org(country: string, extra: Record<string, unknown> = {}) {
  return ownerWithOrg(env.app, `global-${country.toLowerCase()}-${++n}`, { country, ...extra });
}

async function category(o: Owner, name: string): Promise<string> {
  const cats = body(await o.client.get("/tax-categories")).data as { id: string; name: string }[];
  const found = cats.find((c) => c.name === name);
  if (!found) throw new Error(`no category ${name}: ${cats.map((c) => c.name).join(", ")}`);
  return found.id;
}

async function company(o: Owner, fields: Record<string, unknown>) {
  const res = await o.client.post("/companies", {
    name: `Customer ${Math.random().toString(36).slice(2, 8)}`,
    ...fields,
  });
  expectStatus(res, 201);
  return body(res).data;
}

async function draftInvoice(o: Owner, fields: Record<string, unknown>) {
  const res = await o.client.post("/invoices", { payment_terms_days: 30, ...fields });
  expectStatus(res, 201);
  return body(res).data;
}

async function issue(o: Owner, id: string) {
  const res = await o.client.post(`/invoices/${id}/issue`, {});
  expectStatus(res, 200);
  return body(res).data.invoice;
}

describe("UAE VAT (GLB-AE)", () => {
  it("GLB-AE-001 VAT 5% invoice in AED with TRNs; a USD invoice needs the AED rate; numbers by calendar year", async () => {
    const o = await org("AE");
    expectStatus(
      await o.client.post("/tax-registrations", {
        tax_id: "100123456700003",
        region_code: "DU",
        legal_name: "Falcon Trading LLC",
        address_line1: "Office 1203, Tower A, Business Bay",
        city: "Dubai",
      }),
      201,
    );
    const vat5 = await category(o, "VAT 5%");
    const customer = await company(o, {
      name: "Gulf Retail LLC",
      country: "AE",
      region_code: "SH",
      tax_status: "registered",
      tax_id: "100987654300003",
    });
    expect(customer).toMatchObject({ tax_id_type: "AE_TRN", tax_id: "100987654300003" });

    // 2 × 1,250.00 = 2,500.00; VAT 5% = 125.00; total 2,625.00. No round-off to whole dirhams.
    const inv = await draftInvoice(o, {
      company_id: customer.id,
      items: [{ name: "Shelving units", quantity: "2", unit_price: "1250", tax_category_id: vat5 }],
    });
    expect(inv).toMatchObject({
      currency: "AED",
      tax_regime: "vat",
      tax_treatment: "standard",
      place_of_supply_country: "AE",
      taxable_total: "2500.00",
      tax_total: "125.00",
      round_off: "0.00",
      grand_total: "2625.00",
    });
    expect(inv.tax_totals).toEqual([{ type: "VAT", rate: "5", amount: "125.00" }]);
    expect(inv.supplier).toMatchObject({ registered: true, tax_id: "100123456700003", tax_id_label: "TRN" });
    expect(inv.customer).toMatchObject({ tax_id: "100987654300003", tax_id_type: "AE_TRN" });
    const issued = await issue(o, inv.id);
    expect(issued.number).toBe("INV-2026-00001");
    const pdf = await o.client.get(`/invoices/${inv.id}/pdf`);
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");

    // A USD invoice must carry the AED rate (VAT is stated in AED, Executive Regulation Art. 59).
    const line = { name: "Consulting", quantity: "1", unit_price: "1000", tax_category_id: vat5 };
    const noRate = await o.client.post("/invoices", {
      company_id: customer.id,
      currency: "USD",
      items: [line],
    });
    expect(noRate.statusCode).toBe(422);
    expect(body(noRate).error!.details[0]!.field).toBe("exchange_rate");
    // 1,000.00 USD, VAT 50.00 USD (183.63 AED at 3.6725).
    const usd = await draftInvoice(o, {
      company_id: customer.id,
      currency: "USD",
      exchange_rate: "3.6725",
      items: [line],
    });
    expect(usd).toMatchObject({ currency: "USD", exchange_rate: "3.6725000000", tax_total: "50.00" });
    const usdIssued = await issue(o, usd.id);
    expect(usdIssued.number).toBe("INV-2026-00002");
    expect((await o.client.get(`/invoices/${usd.id}/pdf`)).statusCode).toBe(200);
    // Quotations are not tax documents: no rate needed.
    expectStatus(
      await o.client.post("/quotations", { company_id: customer.id, currency: "USD", items: [line] }),
      201,
    );
  });
});

describe("UK VAT (GLB-GB)", () => {
  it("GLB-GB-001 standard and reduced rates, reverse charge to an EU business, EUR needs the GBP rate", async () => {
    const o = await org("GB");
    const reg = await o.client.post("/tax-registrations", {
      tax_id: "GB 100 0000 47",
      legal_name: "Thames Tools Ltd",
      address_line1: "1 Bankside",
      city: "London",
      postal_code: "SE1 9JA",
    });
    expectStatus(reg, 201);
    expect(body(reg).data).toMatchObject({ tax_id_type: "GB_VAT", tax_id: "GB100000047" });
    const bad = await o.client.post("/tax-registrations", {
      tax_id: "GB000000047",
      legal_name: "X",
      address_line1: "1 Bankside",
      city: "London",
      postal_code: "SE1 9JA",
    });
    expect(body(bad).error!.details[0]).toMatchObject({ field: "tax_id", code: "tax_id_checksum" });

    const standard = await category(o, "Standard 20%");
    const reduced = await category(o, "Reduced 5%");
    const local = await company(o, { name: "Camden Hardware Ltd", country: "GB" });
    // 100.00 at 20% = 20.00; 50.00 at 5% = 2.50; VAT 22.50; total 172.50.
    const inv = await draftInvoice(o, {
      company_id: local.id,
      items: [
        { name: "Drill", quantity: "1", unit_price: "100", tax_category_id: standard },
        { name: "Child car seat", quantity: "1", unit_price: "50", tax_category_id: reduced },
      ],
    });
    expect(inv).toMatchObject({
      currency: "GBP",
      tax_treatment: "standard",
      taxable_total: "150.00",
      tax_total: "22.50",
      grand_total: "172.50",
    });
    expect(inv.tax_totals).toEqual(
      expect.arrayContaining([
        { type: "VAT", rate: "20", amount: "20.00" },
        { type: "VAT", rate: "5", amount: "2.50" },
      ]),
    );
    // Numbers restart each April (UK financial year) but show the calendar year.
    expect((await issue(o, inv.id)).number).toBe("INV-2026-00001");

    // A German business customer: reverse charge, no UK VAT, flagged on the invoice.
    const eu = await company(o, {
      name: "Rhein Werkzeuge GmbH",
      country: "DE",
      tax_status: "registered",
      tax_id_type: "EU_VAT",
      tax_id: "DE123456789",
    });
    const rc = await draftInvoice(o, {
      company_id: eu.id,
      tax_treatment: "reverse_charge",
      currency: "GBP",
      items: [{ name: "Drill", quantity: "10", unit_price: "100", tax_category_id: standard }],
    });
    expect(rc).toMatchObject({
      tax_treatment: "reverse_charge",
      place_of_supply_country: "DE",
      reverse_charge: true,
      tax_total: "0.00",
      grand_total: "1000.00",
    });
    // Without a choice, a supply abroad defaults to zero-rated.
    const zr = await draftInvoice(o, {
      company_id: eu.id,
      items: [{ name: "Drill", quantity: "1", unit_price: "100", tax_category_id: standard }],
    });
    expect([zr.tax_treatment, zr.tax_total]).toEqual(["zero_rated", "0.00"]);
    // India GST treatments do not exist under VAT.
    const wrong = await o.client.post("/invoices", {
      company_id: local.id,
      tax_treatment: "export_lut",
      items: [{ name: "Drill", quantity: "1", unit_price: "100", tax_category_id: standard }],
    });
    expect(body(wrong).error!.details[0]!.field).toBe("tax_treatment");
    // A EUR invoice must state the VAT in sterling, so it needs the GBP rate.
    const eur = await o.client.post("/invoices", {
      company_id: local.id,
      currency: "EUR",
      items: [{ name: "Drill", quantity: "1", unit_price: "100", tax_category_id: standard }],
    });
    expect(body(eur).error!.details[0]!.field).toBe("exchange_rate");
  });
});

describe("US sales tax (GLB-US)", () => {
  it("GLB-US-001 jurisdiction rate by component, exempt customers and non-taxable items", async () => {
    const o = await org("US");
    const rate = await o.client.post("/sales-tax-rates", {
      name: "San Francisco, CA",
      region_code: "CA",
      components: [
        { code: "STATE", rate: "6" },
        { code: "COUNTY", rate: "0.25" },
        { code: "DISTRICT", rate: "2.375" },
      ],
      is_default: true,
    });
    expectStatus(rate, 201);
    expect(body(rate).data.total_rate).toBe("8.625");
    const taxable = await category(o, "Taxable");
    const nonTaxable = await category(o, "Non-taxable");
    const ca = await company(o, { name: "Golden Gate Supply Inc", country: "US", region_code: "CA" });
    // 2 × 49.99 = 99.98. STATE 6% = 5.9988 → 6.00; COUNTY 0.25% = 0.24995 → 0.25;
    // DISTRICT 2.375% = 2.374525 → 2.37. Tax 8.62; total 108.60.
    const inv = await draftInvoice(o, {
      company_id: ca.id,
      items: [
        { name: "Widget", quantity: "2", unit_price: "49.99", tax_category_id: taxable },
        { name: "Installation labor", quantity: "1", unit_price: "100", tax_category_id: nonTaxable },
      ],
    });
    expect(inv).toMatchObject({
      currency: "USD",
      tax_regime: "us_sales_tax",
      tax_treatment: "standard",
      sales_tax_rate_id: body(rate).data.id,
      place_of_supply_region: "CA",
      taxable_total: "199.98",
      tax_total: "8.62",
      grand_total: "208.60",
    });
    expect(inv.tax_totals).toEqual([
      { type: "STATE", rate: "6", amount: "6.00" },
      { type: "COUNTY", rate: "0.25", amount: "0.25" },
      { type: "DISTRICT", rate: "2.375", amount: "2.37" },
    ]);
    expect(inv.supplier.registered).toBe(true);
    expect((await issue(o, inv.id)).number).toBe("INV-2026-00001");

    const exempt = await company(o, {
      name: "Bay Area School District",
      country: "US",
      region_code: "CA",
      tax_exempt: true,
    });
    const ex = await draftInvoice(o, {
      company_id: exempt.id,
      items: [{ name: "Widget", quantity: "2", unit_price: "49.99", tax_category_id: taxable }],
    });
    expect([ex.tax_treatment, ex.tax_total, ex.grand_total]).toEqual(["exempt", "0.00", "99.98"]);
    // Sales tax rates belong to the US regime only.
    const uk = await org("GB");
    const refused = await uk.client.post("/sales-tax-rates", {
      name: "X",
      components: [{ code: "STATE", rate: "5" }],
    });
    expect(refused.statusCode).toBe(422);
  });
});

describe("currencies and precision (GLB-CUR)", () => {
  /** An Indian seller not registered for GST, so amounts carry no tax and stay easy to check. */
  const indiaSeller = () => org("IN");

  it("GLB-CUR-001 a yen invoice has no decimals; payments must match the invoice currency and precision", async () => {
    const o = await indiaSeller();
    const gst18 = await category(o, "GST 18%");
    const jp = await company(o, { name: "Sakura Trading KK", country: "JP" });
    // Unregistered seller (no GSTIN): no GST. 3 × 333 = 999 JPY; no decimals anywhere.
    const inv = await draftInvoice(o, {
      company_id: jp.id,
      currency: "JPY",
      items: [{ name: "Spice samples", quantity: "3", unit_price: "333", tax_category_id: gst18 }],
    });
    expect(inv).toMatchObject({ currency: "JPY", tax_treatment: "export_with_payment", grand_total: "999" });
    const issued = await issue(o, inv.id);
    expect(issued.balance_due).toBe("999");
    const fraction = await o.client.post("/payments", {
      company_id: jp.id,
      currency: "JPY",
      amount: "999.5",
      method: "bank_transfer",
    });
    expect(body(fraction).error!.details[0]).toMatchObject({ field: "amount", code: "invalid_amount" });
    const inr = await o.client.post("/payments", {
      company_id: jp.id,
      currency: "INR",
      amount: "999",
      method: "bank_transfer",
      allocations: [{ invoice_id: inv.id, amount: "999" }],
    });
    expect(body(inr).error!.details[0]).toMatchObject({ code: "currency_mismatch" });
    const paid = await o.client.post("/payments", {
      company_id: jp.id,
      currency: "JPY",
      amount: "999",
      method: "online",
      allocations: [{ invoice_id: inv.id, amount: "999" }],
    });
    expectStatus(paid, 201);
    expect(body(paid).data).toMatchObject({ currency: "JPY", amount: "999", unallocated: "0" });
    expect(body(await o.client.get(`/invoices/${inv.id}`)).data).toMatchObject({
      status: "paid",
      balance_due: "0",
    });
    // Receivables never add yen to rupees.
    const summary = body(await o.client.get(`/companies/${jp.id}/billing-summary`)).data;
    expect(summary.currencies.map((c: any) => [c.currency, c.invoiced])).toEqual([["JPY", "999"]]);

    // A yen deal's product lines round to whole yen: 3 × 333.5 less 10% = 900.45 → 900.
    const deal = body(
      await o.client.post("/deals", { name: "Sakura samples", company_id: jp.id, currency: "JPY" }),
    ).data;
    const items = await o.client.put(`/deals/${deal.id}/items`, {
      items: [{ name: "Spice samples", quantity: "3", unit_price: "333.5", discount_percent: "10" }],
    });
    expectStatus(items, 200);
    expect(body(items).data).toMatchObject({ value: "900", currency: "JPY" });
    expect(body(items).data.items[0].amount).toBe("900");
  });

  it("GLB-CUR-002 Kuwaiti dinars keep three decimals; org currency is fixed once documents exist", async () => {
    const o = await indiaSeller();
    expectStatus(await o.client.patch("/settings/sales", { round_off_to_whole: false }), 200);
    const kw = await company(o, { name: "Al Noor Trading", country: "KW" });
    const res = await o.client.post("/quotations", {
      company_id: kw.id,
      currency: "KWD",
      items: [
        {
          name: "Saffron",
          quantity: "1",
          unit_price: "10.125",
          tax_category_id: await category(o, "GST 18%"),
        },
      ],
    });
    expectStatus(res, 201);
    // Unregistered seller: no GST. 10.125 KWD stays at 3 decimals.
    expect(body(res).data.current).toMatchObject({
      currency: "KWD",
      grand_total: "10.125",
      round_off: "0.000",
    });
    const changed = await o.client.patch("/organization", { default_currency: "USD" });
    expect(changed.statusCode).toBe(409);
  });

  it("GLB-NUM-001 number patterns are checked against the country's length limit", async () => {
    const o = await org("IN");
    const noSeq = await o.client.patch("/settings/billing", { number_pattern: "{PREFIX}/{FY}" });
    expect(noSeq.statusCode).toBe(422);
    const tooLong = await o.client.patch("/settings/billing", {
      invoice_prefix: "ABCDE",
      number_pattern: "{PREFIX}-{YYYY}-{MM}/{FY}/{SEQ}",
    });
    expect(tooLong.statusCode).toBe(422);
    expect(body(tooLong).error!.details[0]!.code).toBe("number_too_long");
    const ok = await o.client.patch("/settings/billing", { number_pattern: "{PREFIX}-{YY}{MM}-{SEQ}" });
    expectStatus(ok, 200);
    expect(body(ok).data).toMatchObject({ number_pattern: "{PREFIX}-{YY}{MM}-{SEQ}", number_max_length: 16 });
    const late = await o.client.patch("/settings/billing", {
      late_fee_type: "percent",
      late_fee_value: "1.5",
    });
    expect(body(late).error!.details[0]!.field).toBe("late_fee_period_days");
    expectStatus(
      await o.client.patch("/settings/billing", {
        late_fee_type: "percent",
        late_fee_value: "1.5",
        late_fee_period_days: 30,
      }),
      200,
    );
  });
});
