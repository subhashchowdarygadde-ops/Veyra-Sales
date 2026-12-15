import { gstinCheckCharacter } from "@veyra-sales/money";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { amountInWords, formatIndian } from "../src/modules/sales/index.js";
import { DAY } from "../src/shared/clock.js";
import { withTenant } from "../src/shared/db.js";
import { addMember, Client, createTestEnv, ownerWithOrg, type TestEnv } from "./helpers.js";

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("veyra_sales_salestest_api", {
    WEB_PUBLIC_URL: "https://sales.example.test",
    SESSION_TTL_HOURS: "2160", // expiry tests move the clock forward by weeks
  });
});
afterAll(async () => env?.close());
afterEach(() => env.clock.set(new Date("2026-12-14T09:00:00Z")));

type Body = {
  data: any;
  meta: any;
  error?: { code: string; message: string; details: { field?: string; code: string }[] };
};
const body = (res: { json(): unknown }) => res.json() as Body;
type Owner = Awaited<ReturnType<typeof ownerWithOrg>>;

const gstin = (state: string, pan: string) => {
  const first14 = `${state}${pan}1Z`;
  return first14 + gstinCheckCharacter(first14);
};

function expectStatus(res: { statusCode: number; body: string }, status: number) {
  if (res.statusCode !== status) throw new Error(`expected ${status}, got ${res.statusCode}: ${res.body}`);
}

let slugCounter = 0;
/** An organization registered for GST in Karnataka (29) unless `registered` is false. */
async function newOrg(registered = true): Promise<Owner> {
  const o = await ownerWithOrg(env.app, `sales-org-${++slugCounter}`);
  if (registered) {
    const res = await o.client.post("/tax-registrations", {
      tax_id: gstin("29", `AAACV${String(1000 + slugCounter)}F`),
      legal_name: `Veyra Test ${slugCounter} Pvt Ltd`,
      address_line1: "12 MG Road",
      city: "Bengaluru",
      postal_code: "560001",
      is_default: true,
    });
    expectStatus(res, 201);
  }
  return o;
}

async function taxCategory(o: Owner, name: string): Promise<string> {
  const cats = body(await o.client.get("/tax-categories")).data as { id: string; name: string }[];
  return cats.find((c) => c.name === name)!.id;
}

async function product(o: Owner, fields: Record<string, unknown>) {
  const res = await o.client.post("/products", fields);
  expectStatus(res, 201);
  return body(res).data;
}

async function company(o: Owner, fields: Record<string, unknown> = {}) {
  const res = await o.client.post("/companies", {
    name: `Customer ${Math.random().toString(36).slice(2, 8)}`,
    ...fields,
  });
  expectStatus(res, 201);
  return body(res).data;
}

async function quote(o: Owner, fields: Record<string, unknown>) {
  const res = await o.client.post("/quotations", fields);
  expectStatus(res, 201);
  return body(res).data;
}

const tokenOf = (shareUrl: string) => shareUrl.split("/q/")[1]!;

describe("catalogue (SAL-CAT)", () => {
  it("SAL-CAT-001 seeds GST categories effective 22 Sep 2025 for every new organization", async () => {
    const o = await newOrg();
    const cats = body(await o.client.get("/tax-categories")).data as any[];
    expect(cats.map((c) => [c.name, c.kind, c.total_rate, c.reporting_code])).toEqual([
      ["GST 0%", "taxable", "0", null],
      ["GST 5%", "taxable", "5", null],
      ["GST 18%", "taxable", "18", null],
      ["GST 40%", "taxable", "40", null],
      ["Exempt", "exempt", "0", null],
      // Nil rated and non-GST map onto the regime-neutral kinds and keep their GST return code.
      ["Nil rated", "zero_rated", "0", "nil_rated"],
      ["Non-GST", "out_of_scope", "0", "non_gst"],
    ]);
    expect(cats[2].components).toEqual([{ code: "GST", rate: "18" }]);
    expect(cats[2].rates[0]).toMatchObject({ effective_from: "2025-09-22", effective_to: null });
    const settings = body(await o.client.get("/settings/sales")).data;
    expect(settings).toMatchObject({
      quotation_prefix: "QT",
      quotation_validity_days: 30,
      round_off_to_whole: true,
      number_pattern: "{PREFIX}/{FY}/{SEQ}",
    });
  });

  it("SAL-CAT-002 validates products, keeps SKUs unique and hides cost price without product:read_cost", async () => {
    const o = await newOrg();
    const gst18 = await taxCategory(o, "GST 18%");
    const badSac = await o.client.post("/products", {
      type: "service",
      name: "Consulting",
      item_code: "8471",
      selling_price: "1000",
      tax_category_id: gst18,
    });
    expect(badSac.statusCode).toBe(422);
    expect(body(badSac).error!.details[0]).toMatchObject({ field: "item_code", code: "invalid_hsn_sac" });
    const floatPrice = await o.client.post("/products", {
      type: "service",
      name: "Consulting",
      selling_price: 1000.5,
      tax_category_id: gst18,
    });
    expect(floatPrice.statusCode).toBe(422); // prices are decimal strings, never JSON numbers

    const p = await product(o, {
      type: "service",
      name: "Implementation",
      sku: "IMPL-01",
      item_code: "998314",
      unit: "hrs",
      selling_price: "2500.5",
      cost_price: "1200",
      tax_category_id: gst18,
    });
    expect(p).toMatchObject({
      unit: "HRS",
      selling_price: "2500.5000",
      cost_price: "1200.0000",
      tax_category_name: "GST 18%",
    });
    const dup = await o.client.post("/products", {
      type: "service",
      name: "Other",
      sku: "impl-01",
      selling_price: "1",
      tax_category_id: gst18,
    });
    expect(dup.statusCode).toBe(409);

    const rep = await addMember(env.app, o, "sales_rep", "Catalogue Rep");
    const seen = body(await rep.client.get(`/products/${p.id}`)).data;
    expect(seen.selling_price).toBe("2500.5000");
    expect(seen.cost_price).toBeNull();
    expect(
      (
        await rep.client.post("/products", {
          type: "goods",
          name: "X",
          selling_price: "1",
          tax_category_id: gst18,
        })
      ).statusCode,
    ).toBe(403);
    expect((await rep.client.patch(`/products/${p.id}`, { selling_price: "1" })).statusCode).toBe(403);
  });

  it("SAL-CAT-003 applies the tax rate in force on the document date when a rate changes", async () => {
    const o = await newOrg();
    const gst18 = await taxCategory(o, "GST 18%");
    const early = await o.client.post(`/tax-categories/${gst18}/rates`, {
      components: [{ code: "GST", rate: "12" }],
      effective_from: "2025-01-01",
    });
    expect(early.statusCode).toBe(422); // cannot slip a rate in before the latest one
    expectStatus(
      await o.client.post(`/tax-categories/${gst18}/rates`, {
        components: [{ code: "GST", rate: "12" }],
        effective_from: "2027-01-01",
      }),
      201,
    );
    const cat = (body(await o.client.get("/tax-categories")).data as any[]).find((c) => c.id === gst18);
    expect(cat.rates.map((r: any) => [r.components, r.effective_from, r.effective_to])).toEqual([
      [[{ code: "GST", rate: "12" }], "2027-01-01", null],
      [[{ code: "GST", rate: "18" }], "2025-09-22", "2027-01-01"],
    ]);

    const customer = await company(o, { region_code: "29" });
    const line = { name: "Support", quantity: "1", unit_price: "1000", tax_category_id: gst18 };
    const now = await quote(o, { company_id: customer.id, items: [line] });
    const later = await quote(o, { company_id: customer.id, issue_date: "2027-01-05", items: [line] });
    expect(now.current.tax_total).toBe("180.00");
    expect(later.current.tax_total).toBe("120.00");
    expect(later.current.items[0].tax_rates).toEqual([{ code: "GST", rate: "12" }]);
  });

  it("SAL-PL-001 uses the customer's price list, falling back to the selling price", async () => {
    const o = await newOrg();
    const gst18 = await taxCategory(o, "GST 18%");
    const a = await product(o, {
      type: "goods",
      name: "Router",
      item_code: "85176290",
      selling_price: "1000",
      tax_category_id: gst18,
    });
    const b = await product(o, {
      type: "goods",
      name: "Cable",
      item_code: "8544",
      selling_price: "50",
      tax_category_id: gst18,
    });
    const list = body(await o.client.post("/price-lists", { name: "Distributor" })).data;
    expectStatus(
      await o.client.put(`/price-lists/${list.id}/items`, {
        items: [{ product_id: a.id, unit_price: "900" }],
      }),
      200,
    );
    const dist = await company(o, { region_code: "29", price_list_id: list.id });
    const retail = await company(o, { region_code: "29" });

    expect(body(await o.client.get(`/products/${a.id}/price?company_id=${dist.id}`)).data).toMatchObject({
      unit_price: "900.0000",
      source: "price_list",
    });
    expect(body(await o.client.get(`/products/${a.id}/price?company_id=${retail.id}`)).data).toMatchObject({
      unit_price: "1000.0000",
      source: "selling_price",
    });
    const q = await quote(o, {
      company_id: dist.id,
      items: [
        { product_id: a.id, quantity: "2" },
        { product_id: b.id, quantity: "10" },
      ],
    });
    expect(q.current.items.map((i: any) => [i.name, i.unit_price, i.taxable])).toEqual([
      ["Router", "900.0000", "1800.00"],
      ["Cable", "50.0000", "500.00"],
    ]);
    const detail = body(await o.client.get(`/price-lists/${list.id}`)).data;
    expect(detail.companies.map((c: any) => c.id)).toEqual([dist.id]);
  });
});

describe("quotations (SAL-Q)", () => {
  it("SAL-Q-001 scenario 2: deal -> products -> quotation -> send -> customer acceptance, with full history", async () => {
    const o = await newOrg();
    const gst18 = await taxCategory(o, "GST 18%");
    const gst5 = await taxCategory(o, "GST 5%");
    const service = await product(o, {
      type: "service",
      name: "CRM rollout",
      item_code: "998314",
      selling_price: "50000",
      tax_category_id: gst18,
    });
    const goods = await product(o, {
      type: "goods",
      name: "Barcode scanner",
      item_code: "84719000",
      selling_price: "1200",
      tax_category_id: gst5,
    });
    const customer = await company(o, {
      name: "Acme Retail",
      tax_status: "registered",
      tax_id: gstin("29", "AABCA1234B"),
    });
    const contact = body(
      await o.client.post("/contacts", {
        company_id: customer.id,
        first_name: "Asha",
        email: "asha@acme.example",
      }),
    ).data;
    const deal = body(
      await o.client.post("/deals", {
        name: "Acme rollout",
        company_id: customer.id,
        primary_contact_id: contact.id,
      }),
    ).data;

    // Add products to the deal: the deal value follows the lines (before tax).
    const items = await o.client.put(`/deals/${deal.id}/items`, {
      items: [
        { product_id: service.id, quantity: "2", discount_percent: "10" },
        { product_id: goods.id, quantity: "3" },
      ],
    });
    expectStatus(items, 200);
    expect(body(items).data.value).toBe("93600.00");
    expect(body(await o.client.get(`/deals/${deal.id}`)).data.value).toBe("93600.00");

    // Generate the quotation from the deal.
    const q = await quote(o, { deal_id: deal.id });
    expect(q).toMatchObject({
      number: "QT/26-27/00001",
      status: "draft",
      company_id: customer.id,
      contact_id: contact.id,
      version: 1,
    });
    expect(q.issue_date).toBe("2026-12-14");
    expect(q.valid_until).toBe("2027-01-13");
    const v = q.current;
    expect(v).toMatchObject({
      currency: "INR",
      exchange_rate: null,
      tax_regime: "in_gst",
      tax_treatment: "regular",
      place_of_supply_region: "29",
      place_of_supply_country: "IN",
    });
    expect(v.supplier).toMatchObject({ registered: true, region_code: "29" });
    expect(v.customer).toMatchObject({
      name: "Acme Retail",
      tax_id: gstin("29", "AABCA1234B"),
      contact: { name: "Asha" },
    });
    expect(
      v.items.map((i: any) => [
        i.name,
        i.quantity,
        i.unit_price,
        i.gross,
        i.line_discount,
        i.taxable,
        i.tax_total,
        i.total,
      ]),
    ).toEqual([
      ["CRM rollout", "2.0000", "50000.0000", "100000.00", "10000.00", "90000.00", "16200.00", "106200.00"],
      ["Barcode scanner", "3.0000", "1200.0000", "3600.00", "0.00", "3600.00", "180.00", "3780.00"],
    ]);
    expect(v.tax_totals).toEqual([
      { type: "CGST", rate: "9", amount: "8100.00" },
      { type: "SGST", rate: "9", amount: "8100.00" },
      { type: "CGST", rate: "2.5", amount: "90.00" },
      { type: "SGST", rate: "2.5", amount: "90.00" },
    ]);
    expect([v.subtotal, v.discount_total, v.taxable_total, v.tax_total, v.round_off, v.grand_total]).toEqual([
      "103600.00",
      "10000.00",
      "93600.00",
      "16380.00",
      "0.00",
      "109980.00",
    ]);

    // Edit the draft, then send it by email.
    expectStatus(
      await o.client.patch(`/quotations/${q.id}`, { notes: "Delivery in 2 weeks", terms: "50% advance" }),
      200,
    );
    env.clock.advance(60_000);
    const sent = await o.client.post(`/quotations/${q.id}/send`, {
      email: { to: ["asha@acme.example"], message: "As discussed." },
    });
    expectStatus(sent, 200);
    const s = body(sent).data;
    expect(s.quotation.status).toBe("sent");
    expect(s.quotation.locked_at).not.toBeNull();
    expect(s.email_status).toBe("queued");
    expect(s.share_url).toMatch(/^https:\/\/sales\.example\.test\/q\/[A-Za-z0-9_-]{40,}$/);
    const email = await withTenant(
      env.db,
      o.orgId,
      async (tx) =>
        (
          await tx.query(
            "SELECT to_addresses, subject, body_text, status FROM email_messages WHERE related_id = $1",
            [q.id],
          )
        ).rows,
    );
    expect(email).toHaveLength(1);
    expect(email[0]).toMatchObject({ to_addresses: ["asha@acme.example"], status: "queued" });
    expect(email[0].subject).toBe(`Quotation QT/26-27/00001 from sales-org-${slugCounter}`);
    expect(email[0].body_text).toContain(s.share_url);
    expect(email[0].body_text).toContain("INR 109980.00");

    // A sent version is locked.
    const edit = await o.client.patch(`/quotations/${q.id}`, { notes: "changed" });
    expect(edit.statusCode).toBe(409);
    expect(body(edit).error!.code).toBe("invalid_state_transition");

    // The customer opens the link (no sign-in) and accepts.
    const anon = new Client(env.app);
    const token = tokenOf(s.share_url);
    const view = body(await anon.get(`/public/quotations/${token}`)).data;
    expect(view).toMatchObject({
      number: "QT/26-27/00001",
      status: "sent",
      grand_total: "109980.00",
      can_respond: true,
      notes: "Delivery in 2 weeks",
    });
    expect(view.items[0]).not.toHaveProperty("tax_category_id");
    expect(view).toMatchObject({ currency: "INR", tax_regime: "in_gst", tax_treatment: "regular" });
    const pdf = await anon.get(`/public/quotations/${token}/pdf`);
    expect(pdf.headers["content-type"]).toBe("application/pdf");
    env.clock.advance(60_000);
    const accepted = await anon.post(`/public/quotations/${token}/accept`, {
      name: "Asha Rao",
      note: "Go ahead",
    });
    expectStatus(accepted, 200);
    expect(body(accepted).data).toMatchObject({
      status: "accepted",
      decided_by_name: "Asha Rao",
      can_respond: false,
    });
    expect(
      (await anon.post(`/public/quotations/${token}/reject`, { name: "Asha", reason: "x" })).statusCode,
    ).toBe(409);

    const after = body(await o.client.get(`/quotations/${q.id}`)).data;
    expect(after).toMatchObject({
      status: "accepted",
      decision_channel: "customer_link",
      decided_by_name: "Asha Rao",
    });

    // Complete history: document events, audit log and outbox.
    const history = body(await o.client.get(`/quotations/${q.id}/history`)).data as any[];
    expect(history.map((h) => [h.event, h.actor_type, h.version])).toEqual([
      ["created", "user", 1],
      ["updated", "user", 1],
      ["sent", "user", 1],
      ["accepted", "customer", 1],
    ]);
    expect(history[2].note).toBe("Email queued to asha@acme.example");
    expect(history[3]).toMatchObject({ actor_name: "Asha Rao", note: "Go ahead" });
    const audit = await withTenant(
      env.db,
      o.orgId,
      async (tx) =>
        (
          await tx.query(
            "SELECT action, actor_type FROM audit_logs WHERE entity_id = $1 ORDER BY occurred_at, id",
            [q.id],
          )
        ).rows,
    );
    expect(audit.map((a) => `${a.action}:${a.actor_type}`)).toEqual([
      "quotation.created:user",
      "quotation.updated:user",
      "quotation.sent:user",
      "quotation.accepted:portal_customer",
    ]);
    const outbox = await withTenant(
      env.db,
      o.orgId,
      async (tx) =>
        (await tx.query("SELECT event_type FROM outbox_events WHERE subject_id = $1 ORDER BY id", [q.id]))
          .rows,
    );
    expect(outbox.map((e) => e.event_type)).toEqual([
      "quotation.created",
      "quotation.sent",
      "quotation.accepted",
    ]);
    const dealQuotes = body(await o.client.get(`/quotations?deal_id=${deal.id}`)).data;
    expect(dealQuotes.map((x: any) => x.id)).toEqual([q.id]);
  });

  it("SAL-Q-002 inter-state IGST, round-off, expiry and revision that preserves the original version", async () => {
    const o = await newOrg();
    const gst18 = await taxCategory(o, "GST 18%");
    const customer = await company(o, { tax_status: "registered", tax_id: gstin("27", "AABCM1234C") });
    const q = await quote(o, {
      company_id: customer.id,
      items: [
        {
          name: "Annual licence",
          item_code: "997331",
          quantity: "1",
          unit_price: "999.99",
          tax_category_id: gst18,
        },
      ],
    });
    expect(q.current.place_of_supply_region).toBe("27");
    expect(q.current.tax_totals).toEqual([{ type: "IGST", rate: "18", amount: "180.00" }]);
    expect([
      q.current.taxable_total,
      q.current.tax_total,
      q.current.round_off,
      q.current.grand_total,
    ]).toEqual(["999.99", "180.00", "0.01", "1180.00"]);
    expectStatus(await o.client.post(`/quotations/${q.id}/send`, {}), 200);

    // 31 days later the quotation is past valid_until: shown as expired, cannot be accepted.
    env.clock.advance(31 * DAY);
    const expired = body(await o.client.get(`/quotations/${q.id}`)).data;
    expect([expired.status, expired.effective_status]).toEqual(["sent", "expired"]);
    expect(body(await o.client.get("/quotations?status=expired")).data.map((x: any) => x.id)).toEqual([q.id]);
    const late = await o.client.post(`/quotations/${q.id}/accept`, { accepted_by_name: "Late" });
    expect(late.statusCode).toBe(409);
    expect(body(late).error!.message).toMatch(/expired/);

    // Revise: version 2 is a new draft dated today; version 1 stays exactly as sent.
    const revised = body(await o.client.post(`/quotations/${q.id}/revise`)).data;
    expect(revised).toMatchObject({
      status: "draft",
      version: 2,
      issue_date: "2027-01-14",
      valid_until: "2027-02-13",
      has_share_link: false,
    });
    expectStatus(
      await o.client.patch(`/quotations/${q.id}`, {
        items: [{ name: "Annual licence", quantity: "1", unit_price: "950", tax_category_id: gst18 }],
      }),
      200,
    );
    const v1 = body(await o.client.get(`/quotations/${q.id}/versions/1`)).data;
    expect([v1.grand_total, v1.items[0].unit_price, v1.issue_date]).toEqual([
      "1180.00",
      "999.9900",
      "2026-12-14",
    ]);
    expect(v1.locked_at).not.toBeNull();
    const detail = body(await o.client.get(`/quotations/${q.id}`)).data;
    expect(detail.versions.map((x: any) => [x.version, x.grand_total])).toEqual([
      [2, "1121.00"],
      [1, "1180.00"],
    ]);
    expectStatus(await o.client.post(`/quotations/${q.id}/send`, {}), 200);
    const acc = await o.client.post(`/quotations/${q.id}/accept`, { accepted_by_name: "Ravi (by phone)" });
    expectStatus(acc, 200);
    expect(body(acc).data).toMatchObject({
      status: "accepted",
      decision_channel: "internal",
      grand_total: "1121.00",
    });
    const events = (body(await o.client.get(`/quotations/${q.id}/history`)).data as any[]).map(
      (h) => `${h.event}@v${h.version}`,
    );
    expect(events).toEqual(["created@v1", "sent@v1", "revised@v2", "updated@v2", "sent@v2", "accepted@v2"]);
  });

  it("SAL-Q-003 charges no GST for an unregistered supplier, exempt lines or LUT exports; exports use IGST and place 96", async () => {
    const unregistered = await newOrg(false);
    const c1 = await company(unregistered, { region_code: "29" });
    const q1 = await quote(unregistered, {
      company_id: c1.id,
      items: [
        {
          name: "Design",
          quantity: "1",
          unit_price: "10000",
          tax_category_id: await taxCategory(unregistered, "GST 18%"),
        },
      ],
    });
    expect(q1.current.supplier.registered).toBe(false);
    expect([q1.current.tax_total, q1.current.grand_total]).toEqual(["0.00", "10000.00"]);

    const o = await newOrg();
    const local = await company(o, { region_code: "29" });
    const exempt = await quote(o, {
      company_id: local.id,
      items: [
        {
          name: "Training",
          quantity: "1",
          unit_price: "5000",
          tax_category_id: await taxCategory(o, "Exempt"),
        },
        { name: "Kit", quantity: "1", unit_price: "1000", tax_category_id: await taxCategory(o, "GST 18%") },
      ],
    });
    expect(exempt.current.items.map((i: any) => i.tax_total)).toEqual(["0.00", "180.00"]);
    expect(exempt.current.items[0].tax_category_name).toBe("Exempt");

    // A customer outside India is an export; no separate "overseas" treatment is needed.
    const overseas = await company(o, { country: "US", region_code: "CA" });
    const line = {
      name: "SaaS subscription",
      quantity: "12",
      unit_price: "100",
      tax_category_id: await taxCategory(o, "GST 18%"),
    };
    const exp = await quote(o, { company_id: overseas.id, items: [line] });
    expect([
      exp.current.tax_treatment,
      exp.current.place_of_supply_region,
      exp.current.place_of_supply_country,
    ]).toEqual(["export_with_payment", "96", "US"]);
    expect(exp.current.tax_totals).toEqual([{ type: "IGST", rate: "18", amount: "216.00" }]);
    const lut = await quote(o, { company_id: overseas.id, tax_treatment: "export_lut", items: [line] });
    expect([lut.current.tax_total, lut.current.grand_total]).toEqual(["0.00", "1200.00"]);
    const wrong = await o.client.post("/quotations", {
      company_id: local.id,
      tax_treatment: "export_lut",
      items: [line],
    });
    expect(wrong.statusCode).toBe(422);
    expect(body(wrong).error!.details[0]!.field).toBe("tax_treatment");
    // VAT treatments do not exist under India GST.
    const vatOnly = await o.client.post("/quotations", {
      company_id: local.id,
      tax_treatment: "reverse_charge",
      items: [line],
    });
    expect(body(vatOnly).error!.details[0]!.field).toBe("tax_treatment");
  });

  it("SAL-Q-004 enforces discount eligibility on lines and document discounts", async () => {
    const o = await newOrg();
    const gst18 = await taxCategory(o, "GST 18%");
    const fixed = await product(o, {
      type: "goods",
      name: "Fixed price item",
      selling_price: "100",
      tax_category_id: gst18,
      discount_allowed: false,
    });
    const customer = await company(o, { region_code: "29" });
    const lineDisc = await o.client.post("/quotations", {
      company_id: customer.id,
      items: [{ product_id: fixed.id, quantity: "1", discount: { type: "percent", value: "5" } }],
    });
    expect(lineDisc.statusCode).toBe(422);
    expect(body(lineDisc).error!.details[0]).toMatchObject({
      field: "items.0.discount",
      code: "discount_not_allowed",
    });
    const docDisc = await o.client.post("/quotations", {
      company_id: customer.id,
      document_discount: { type: "amount", value: "10" },
      items: [{ product_id: fixed.id, quantity: "1" }],
    });
    expect(body(docDisc).error!.details[0]).toMatchObject({
      field: "document_discount",
      code: "discount_not_allowed",
    });
    const tooBig = await o.client.post("/quotations", {
      company_id: customer.id,
      items: [
        {
          name: "x",
          quantity: "1",
          unit_price: "100",
          tax_category_id: gst18,
          discount: { type: "amount", value: "150" },
        },
      ],
    });
    expect(tooBig.statusCode).toBe(422);
    expect(body(tooBig).error!.details[0]).toMatchObject({
      field: "items.0.discount",
      code: "discount_exceeds_amount",
    });
  });

  it("SAL-Q-005 scopes quotations by owner, role and tenant; customer links can be rotated", async () => {
    const o = await newOrg();
    const gst18 = await taxCategory(o, "GST 18%");
    const repA = await addMember(env.app, o, "sales_rep", "Quote Rep A");
    const repB = await addMember(env.app, o, "sales_rep", "Quote Rep B");
    const viewer = await addMember(env.app, o, "viewer", "Quote Viewer");
    const cA = body(await repA.client.post("/companies", { name: "Rep A customer", region_code: "29" })).data;
    const qa = body(
      await repA.client.post("/quotations", {
        company_id: cA.id,
        items: [{ name: "Service", quantity: "1", unit_price: "100", tax_category_id: gst18 }],
      }),
    ).data;
    expect(qa.number).toBe("QT/26-27/00001");
    expect((await repB.client.get(`/quotations/${qa.id}`)).statusCode).toBe(404);
    expect(body(await repB.client.get("/quotations")).data).toEqual([]);
    // Rep B cannot quote a customer outside their scope either.
    const outside = await repB.client.post("/quotations", {
      company_id: cA.id,
      items: [{ name: "x", quantity: "1", unit_price: "1", tax_category_id: gst18 }],
    });
    expect(outside.statusCode).toBe(422);
    expect((await viewer.client.get(`/quotations/${qa.id}`)).statusCode).toBe(200);
    expect((await viewer.client.post(`/quotations/${qa.id}/send`, {})).statusCode).toBe(403);

    const other = await newOrg();
    expect((await other.client.get(`/quotations/${qa.id}`)).statusCode).toBe(404);

    const sent = body(await repA.client.post(`/quotations/${qa.id}/send`, {})).data;
    const anon = new Client(env.app);
    expect((await anon.get(`/public/quotations/${tokenOf(sent.share_url)}`)).statusCode).toBe(200);
    expect((await anon.get(`/public/quotations/${"x".repeat(43)}`)).statusCode).toBe(404);
    const rotated = body(await repA.client.post(`/quotations/${qa.id}/share-link`)).data;
    expect((await anon.get(`/public/quotations/${tokenOf(sent.share_url)}`)).statusCode).toBe(404);
    expect((await anon.get(`/public/quotations/${tokenOf(rotated.share_url)}`)).statusCode).toBe(200);
    const rejected = await anon.post(`/public/quotations/${tokenOf(rotated.share_url)}/reject`, {
      name: "Buyer",
      reason: "Budget cut",
    });
    expect(body(rejected).data).toMatchObject({ status: "rejected", rejection_reason: "Budget cut" });
  });

  it("SAL-Q-006 renders the quotation PDF from the version snapshot", async () => {
    const o = await newOrg();
    const customer = await company(o, { tax_status: "registered", tax_id: gstin("29", "AABCP1234D") });
    const q = await quote(o, {
      company_id: customer.id,
      terms: "Payment within 15 days.",
      items: [
        {
          name: "Consulting",
          quantity: "10",
          unit_price: "1500",
          tax_category_id: await taxCategory(o, "GST 18%"),
        },
      ],
    });
    const res = await o.client.get(`/quotations/${q.id}/pdf?download=1`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("application/pdf");
    expect(res.headers["content-disposition"]).toBe('attachment; filename="QT-26-27-00001-v1.pdf"');
    expect(res.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
    expect(res.rawPayload.length).toBeGreaterThan(5000);
    expect(formatIndian("1234567.5")).toBe("12,34,567.50");
    expect(formatIndian("-999.999")).toBe("-1,000.00");
    expect(amountInWords("17700.00")).toBe("Rupees Seventeen Thousand Seven Hundred Only");
    expect(amountInWords("12345678.05")).toBe(
      "Rupees One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight and Five Paise Only",
    );
  });
});

describe("quotation preview (SAL-Q-007)", () => {
  it("SAL-Q-007 previews totals with the same engine as saving, without creating anything", async () => {
    const o = await newOrg();
    const customer = await company(o, { tax_status: "registered", tax_id: gstin("27", "AABCQ1234E") });
    const items = [
      {
        name: "Licence",
        quantity: "3",
        unit_price: "333.33",
        tax_category_id: await taxCategory(o, "GST 18%"),
      },
    ];
    const preview = await o.client.post("/quotations/preview", {
      company_id: customer.id,
      document_discount: { type: "percent", value: "5" },
      items,
    });
    expectStatus(preview, 200);
    const p = body(preview).data;
    expect([p.place_of_supply_region, p.tax_treatment, p.supplier_registered]).toEqual([
      "27",
      "regular",
      true,
    ]);
    expect(body(await o.client.get("/quotations")).data).toEqual([]);
    const saved = await quote(o, {
      company_id: customer.id,
      document_discount: { type: "percent", value: "5" },
      items,
    });
    expect([
      saved.current.taxable_total,
      saved.current.tax_total,
      saved.current.round_off,
      saved.current.grand_total,
    ]).toEqual([p.totals.taxableTotal, p.totals.taxTotal, p.totals.roundOff, p.totals.grandTotal]);
    expect(p.totals.taxableTotal).toBe("949.99"); // 999.99 less 5% (50.00)
    const bad = await o.client.post("/quotations/preview", {
      company_id: customer.id,
      items: [{ name: "x", quantity: "1" }],
    });
    expect(bad.statusCode).toBe(422);
    expect(body(bad).error!.details[0]!.field).toBe("items.0.unit_price");
  });
});

describe("sales orders (SAL-SO)", () => {
  it("SAL-SO-001 scenario 3: accepted quotation -> sales order with the accepted amounts, statuses and history", async () => {
    const o = await newOrg();
    const customer = await company(o, { region_code: "29" });
    const q = await quote(o, {
      company_id: customer.id,
      items: [
        {
          name: "Onboarding",
          quantity: "1",
          unit_price: "25000",
          tax_category_id: await taxCategory(o, "GST 18%"),
        },
      ],
    });
    const early = await o.client.post(`/quotations/${q.id}/sales-order`, {});
    expect(early.statusCode).toBe(409);
    expectStatus(await o.client.post(`/quotations/${q.id}/send`, {}), 200);
    expectStatus(await o.client.post(`/quotations/${q.id}/accept`, { accepted_by_name: "Meera" }), 200);

    const bad = await o.client.post(`/quotations/${q.id}/sales-order`, {
      order_date: "2026-12-20",
      expected_delivery_date: "2026-12-01",
    });
    expect(bad.statusCode).toBe(422);
    const created = await o.client.post(`/quotations/${q.id}/sales-order`, {
      expected_delivery_date: "2027-01-10",
      customer_po_number: "PO-7781",
    });
    expectStatus(created, 201);
    const so = body(created).data;
    expect(so).toMatchObject({
      number: "SO/26-27/00001",
      status: "confirmed",
      order_date: "2026-12-14",
      quotation_id: q.id,
      quotation_number: q.number,
      quotation_version: 1,
      grand_total: "29500.00",
      tax_total: "4500.00",
      customer_po_number: "PO-7781",
    });
    expect(so.items.map((i: any) => [i.name, i.taxable, i.total])).toEqual([
      ["Onboarding", "25000.00", "29500.00"],
    ]);
    expect((await o.client.post(`/quotations/${q.id}/sales-order`, {})).statusCode).toBe(409);
    expect(body(await o.client.get(`/quotations/${q.id}`)).data.sales_order_id).toBe(so.id);

    expect((await o.client.post(`/sales-orders/${so.id}/status`, { status: "cancelled" })).statusCode).toBe(
      422,
    );
    expectStatus(await o.client.post(`/sales-orders/${so.id}/status`, { status: "in_progress" }), 200);
    expectStatus(
      await o.client.patch(`/sales-orders/${so.id}`, { expected_delivery_date: "2027-01-15" }),
      200,
    );
    expectStatus(await o.client.post(`/sales-orders/${so.id}/status`, { status: "fulfilled" }), 200);
    const final = await o.client.post(`/sales-orders/${so.id}/status`, { status: "cancelled", reason: "x" });
    expect(final.statusCode).toBe(409);
    const detail = body(await o.client.get(`/sales-orders/${so.id}`)).data;
    expect(detail.history.map((h: any) => h.event)).toEqual([
      "created",
      "in_progress",
      "updated",
      "fulfilled",
    ]);
    const qHistory = (body(await o.client.get(`/quotations/${q.id}/history`)).data as any[]).map(
      (h) => h.event,
    );
    expect(qHistory).toEqual(["created", "sent", "accepted", "converted_to_sales_order"]);
  });

  it("SAL-SO-002 a cancelled order frees the quotation; sales orders respect settings and scope", async () => {
    const o = await newOrg();
    const customer = await company(o, { region_code: "29" });
    const q = await quote(o, {
      company_id: customer.id,
      items: [
        {
          name: "Retainer",
          quantity: "1",
          unit_price: "1000",
          tax_category_id: await taxCategory(o, "GST 18%"),
        },
      ],
    });
    await o.client.post(`/quotations/${q.id}/send`, {});
    await o.client.post(`/quotations/${q.id}/accept`, {});
    const so = body(await o.client.post(`/quotations/${q.id}/sales-order`, {})).data;
    expectStatus(
      await o.client.post(`/sales-orders/${so.id}/status`, {
        status: "cancelled",
        reason: "Customer changed PO",
      }),
      200,
    );
    const again = body(await o.client.post(`/quotations/${q.id}/sales-order`, {})).data;
    expect(again.number).toBe("SO/26-27/00002");

    const rep = await addMember(env.app, o, "sales_rep", "SO Rep");
    expect((await rep.client.get(`/sales-orders/${again.id}`)).statusCode).toBe(404);
    expect((await rep.client.patch("/settings/sales", { quotation_prefix: "QUO" })).statusCode).toBe(403);
    expectStatus(
      await o.client.patch("/settings/sales", { quotation_prefix: "QUOTE", sales_orders_enabled: false }),
      200,
    );
    const q2 = await quote(o, {
      company_id: customer.id,
      items: [
        {
          name: "Retainer",
          quantity: "1",
          unit_price: "1000",
          tax_category_id: await taxCategory(o, "GST 18%"),
        },
      ],
    });
    expect(q2.number).toBe("QUOTE/26-27/0002"); // 16-character limit trims the padding
    await o.client.post(`/quotations/${q2.id}/send`, {});
    await o.client.post(`/quotations/${q2.id}/accept`, {});
    expect((await o.client.post(`/quotations/${q2.id}/sales-order`, {})).statusCode).toBe(409);
  });
});

describe("sales reports (SAL-RPT)", () => {
  it("SAL-RPT-001 summarises the quotation funnel, win rate, orders and top products", async () => {
    const o = await newOrg();
    const gst18 = await taxCategory(o, "GST 18%");
    const p = await product(o, {
      type: "service",
      name: "Audit",
      item_code: "998222",
      selling_price: "10000",
      tax_category_id: gst18,
    });
    const customer = await company(o, { region_code: "29" });
    const mk = async () =>
      quote(o, { company_id: customer.id, items: [{ product_id: p.id, quantity: "1" }] });
    const a = await mk();
    const b = await mk();
    await mk(); // stays draft
    for (const q of [a, b]) await o.client.post(`/quotations/${q.id}/send`, {});
    await o.client.post(`/quotations/${a.id}/accept`, {});
    await o.client.post(`/quotations/${b.id}/reject`, { reason: "Price" });
    await o.client.post(`/quotations/${a.id}/sales-order`, {});

    const rr = await o.client.get("/reports/sales?from=2026-12-01&to=2026-12-31");
    expectStatus(rr, 200);
    const r = body(rr).data;
    // Values are reported per document currency, never converted or added across currencies.
    const inr = (value: string) => [{ currency: "INR", value }];
    expect(r.base_currency).toBe("INR");
    expect(r.quotations).toEqual([
      { status: "accepted", count: 1, values: inr("11800.00") },
      { status: "draft", count: 1, values: inr("11800.00") },
      { status: "rejected", count: 1, values: inr("11800.00") },
    ]);
    expect(r.win_rate_percent).toBe("50.0");
    expect(r.sales_orders).toEqual([{ status: "confirmed", count: 1, values: inr("11800.00") }]);
    expect(r.top_products).toEqual([
      {
        product_id: p.id,
        name: "Audit",
        currency: "INR",
        quantity: "1.0000",
        taxable_value: "10000.00",
        quotations: 1,
      },
    ]);
    expect(r.by_salesperson).toHaveLength(1);
    expect((await o.client.get("/reports/sales?from=2026-12-31&to=2026-12-01")).statusCode).toBe(422);
  });
});
