import { randomBytes } from "node:crypto";
import { gstinCheckCharacter } from "@veyra-sales/money";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "../src/shared/db.js";
import { addMember, createTestEnv, ownerWithOrg, type TestEnv } from "./helpers.js";

/**
 * Reports (Phase 6a, spec Module N). Every expected figure below is worked out by hand in the
 * comments from the records the test creates; nothing is mocked. The organization is in India
 * (Asia/Kolkata, INR) and the clock starts at 14:30 IST on Monday 14 December 2026.
 */
let env: TestEnv;
const START = new Date("2026-12-14T09:00:00Z");
beforeAll(async () => {
  env = await createTestEnv("veyra_sales_reportstest_api", {
    WEB_PUBLIC_URL: "https://sales.example.test",
    SESSION_TTL_HOURS: "4320",
  });
});
afterAll(async () => env?.close());
afterEach(() => env.clock.set(START));

type Body = { data: any; error?: { code: string; message: string } };
const body = (res: { json(): unknown }) => res.json() as Body;
type Owner = Awaited<ReturnType<typeof ownerWithOrg>>;
function expectStatus(res: { statusCode: number; body: string }, status: number) {
  if (res.statusCode !== status) throw new Error(`expected ${status}, got ${res.statusCode}: ${res.body}`);
}
const gstin = (state: string, pan: string) => {
  const first14 = `${state}${pan}1Z`;
  return first14 + gstinCheckCharacter(first14);
};
const DEC = "from=2026-12-01&to=2026-12-31";

let n = 0;
async function newOrg(): Promise<Owner & { gst18: string }> {
  const o = await ownerWithOrg(env.app, `report-org-${++n}`);
  expectStatus(
    await o.client.post("/tax-registrations", {
      tax_id: gstin("29", `AAACR${String(7000 + n)}F`),
      legal_name: `Report Test ${n} Pvt Ltd`,
      address_line1: "9 MG Road",
      city: "Bengaluru",
      postal_code: "560001",
      is_default: true,
    }),
    201,
  );
  const cats = body(await o.client.get("/tax-categories")).data as { id: string; name: string }[];
  return { ...o, gst18: cats.find((c) => c.name === "GST 18%")!.id };
}

async function customer(c: Owner["client"], name: string) {
  const res = await c.post("/companies", {
    name: `${name} ${randomBytes(3).toString("hex")}`,
    region_code: "29",
  });
  expectStatus(res, 201);
  const co = body(res).data;
  expectStatus(
    await c.post(`/companies/${co.id}/addresses`, {
      kind: "billing",
      line1: "1 Brigade Road",
      city: "Bengaluru",
      region_code: "29",
      postal_code: "560025",
      country: "IN",
      is_default: true,
    }),
    201,
  );
  const ct = await c.post("/contacts", {
    first_name: "Meera",
    last_name: "Iyer",
    email: `meera.${randomBytes(3).toString("hex")}@customer.test`,
    company_id: co.id,
    is_primary: true,
  });
  expectStatus(ct, 201);
  return { id: co.id as string, name: co.name as string, contactId: body(ct).data.id as string };
}

const run = async (c: Owner["client"], key: string, query = DEC) => {
  const res = await c.get(`/reports/${key}?${query}`);
  expectStatus(res, 200);
  return body(res).data;
};
/** Rows as plain objects with only the given keys, for compact comparisons. */
const pick = (rows: any[], keys: string[]) => rows.map((r) => Object.fromEntries(keys.map((k) => [k, r[k]])));

describe("report catalogue and access (RPT)", () => {
  it("RPT-001 lists the 12 reports, marks what each role can open, and checks keys, dates and permissions", async () => {
    const o = await newOrg();
    const cat = body(await o.client.get("/reports")).data;
    expect(cat.map((r: any) => r.key)).toEqual([
      "lead_sources",
      "lead_conversion",
      "pipeline",
      "win_loss",
      "sales_performance",
      "quotation_conversion",
      "invoice_register",
      "payment_register",
      "receivables",
      "ageing",
      "customer_revenue",
      "recurring_billing",
    ]);
    expect(cat.every((r: any) => r.available)).toBe(true);

    // A sales rep has report:read but no payment or receivable access.
    const rep = await addMember(env.app, o, "sales_rep", "Ravi Rep");
    const repCat = body(await rep.client.get("/reports")).data;
    expect(repCat.filter((r: any) => !r.available).map((r: any) => r.key)).toEqual([
      "payment_register",
      "receivables",
      "ageing",
      "customer_revenue",
    ]);
    expectStatus(await rep.client.get("/reports/payment_register"), 403);
    expectStatus(await rep.client.get("/reports/ageing"), 403);
    expectStatus(await rep.client.get("/reports/customer_revenue"), 403);
    // A billing executive has no report:read at all.
    const exec = await addMember(env.app, o, "billing_executive", "Bina Exec");
    expectStatus(await exec.client.get("/reports"), 403);
    expectStatus(await exec.client.get("/reports/invoice_register"), 403);

    expectStatus(await o.client.get("/reports/not_a_report"), 404);
    expectStatus(await o.client.get("/reports/lead_sources?from=2026-12-31&to=2026-12-01"), 422);
    expectStatus(await o.client.get("/reports/lead_sources?from=31-12-2026"), 422);
    expectStatus(await o.client.get("/reports/win_loss?group_by=colour"), 422);
    expectStatus(await env.app.inject({ method: "GET", url: "/api/v1/reports" }), 401);

    // Default period: the 1st of the current month to today, in the organization's timezone.
    const def = await run(o.client, "lead_sources", "");
    expect(def.period).toEqual({ from: "2026-12-01", to: "2026-12-14" });
  });
});

describe("sales reports (RPT-SAL)", () => {
  it("RPT-SAL-001 lead source and lead conversion count leads by creation and conversion date", async () => {
    const o = await newOrg();
    const lead = async (input: Record<string, unknown>, createdAt: string) => {
      const l = body(await o.client.post("/leads", input)).data;
      await withTenant(env.db, o.orgId, (tx) =>
        tx.query("UPDATE leads SET created_at = $2 WHERE id = $1", [l.id, createdAt]),
      );
      return l;
    };
    const DEC2 = "2026-12-02T09:00:00Z";
    await lead({ first_name: "Anil", source: "Website" }, DEC2);
    const l2 = await lead({ first_name: "Bhavna", source: "Website" }, DEC2);
    const l3 = await lead({ first_name: "Chetan", source: "Referral", company_name: "Chetan Mills" }, DEC2);
    const l4 = await lead({ first_name: "Deepa" }, DEC2);
    await lead({ first_name: "Esha", source: "Website" }, "2026-11-20T09:00:00Z"); // before the period
    expectStatus(await o.client.patch(`/leads/${l2.id}`, { status: "contacted" }), 200);
    expectStatus(await o.client.patch(`/leads/${l3.id}`, { status: "qualified" }), 200);
    expectStatus(await o.client.patch(`/leads/${l4.id}`, { status: "lost", lost_reason: "No budget" }), 200);
    // Converted at the clock: 14 Dec 09:00 UTC, 12.0 days after it was created.
    expectStatus(
      await o.client.post(`/leads/${l3.id}/convert`, { company: { mode: "new" }, contact: { mode: "new" } }),
      200,
    );

    const src = await run(o.client, "lead_sources");
    // Website: 2 leads (1 contacted); Referral: 1 converted; no source: 1 lost. Esha is outside the period.
    expect(
      pick(src.rows, ["source", "leads", "contacted", "qualified", "converted", "lost", "conversion_rate"]),
    ).toEqual([
      {
        source: "Website",
        leads: 2,
        contacted: 1,
        qualified: 0,
        converted: 0,
        lost: 0,
        conversion_rate: "0.0",
      },
      {
        source: "Not set",
        leads: 1,
        contacted: 0,
        qualified: 0,
        converted: 0,
        lost: 1,
        conversion_rate: "0.0",
      },
      {
        source: "Referral",
        leads: 1,
        contacted: 1,
        qualified: 1,
        converted: 1,
        lost: 0,
        conversion_rate: "100.0",
      },
    ]);
    // 1 converted of 4 = 25.0%
    expect(src.totals).toEqual([
      {
        source: "Total",
        leads: 4,
        contacted: 2,
        qualified: 1,
        converted: 1,
        lost: 1,
        conversion_rate: "25.0",
      },
    ]);
    expect(src.columns.find((c: any) => c.key === "conversion_rate").type).toBe("percent");

    const conv = await run(o.client, "lead_conversion");
    expect(conv.rows).toHaveLength(1);
    expect(conv.rows[0]).toMatchObject({
      owner: `Owner report-org-${n}`,
      created: 4,
      created_converted: 1,
      conversion_rate: "25.0",
      converted_in_period: 1,
      avg_days_to_convert: "12.0",
    });
    // November only: Esha was created, nothing converted.
    const nov = await run(o.client, "lead_conversion", "from=2026-11-01&to=2026-11-30");
    expect(nov.rows[0]).toMatchObject({ created: 1, created_converted: 0, converted_in_period: 0 });
  });

  it("RPT-SAL-002 pipeline, win/loss and sales performance add deal values per stage and owner, inside the caller's record scope", async () => {
    const o = await newOrg();
    const rep = await addMember(env.app, o, "sales_rep", "Ravi Rep");
    const stages = body(await o.client.get("/pipelines")).data[0].stages;
    const stage = (name: string) => stages.find((s: any) => s.name === name).id;
    const deal = async (
      c: Owner["client"],
      value: string,
      move?: string,
      extra: Record<string, unknown> = {},
    ) => {
      const co = await customer(c, "Deal Co");
      const { lost_reason, ...create } = extra;
      const d = body(
        await c.post("/deals", { name: `Deal ${value}`, company_id: co.id, value, ...create }),
      ).data;
      if (move)
        expectStatus(
          await c.post(`/deals/${d.id}/move`, {
            stage_id: stage(move),
            ...(lost_reason ? { lost_reason } : {}),
          }),
          200,
        );
      return d;
    };
    await deal(o.client, "100000", "Proposal"); // 50%
    await deal(o.client, "40000"); // Qualification, 10%
    await deal(rep.client, "20000", "Proposal"); // rep's, 50%
    await deal(o.client, "50000", "Closed Won", { source: "Referral" });
    await deal(rep.client, "30000", "Closed Lost", { lost_reason: "Price" });

    const pipe = await run(o.client, "pipeline");
    expect(pipe.period).toEqual({ as_of: "2026-12-14" });
    // Qualification: 40,000 × 10% = 4,000. Proposal: 100,000 + 20,000 = 120,000 × 50% = 60,000.
    expect(
      pick(pipe.rows, ["stage", "probability", "deals", "value", "weighted_value", "avg_days_in_stage"]),
    ).toEqual([
      {
        stage: "Qualification",
        probability: "10",
        deals: 1,
        value: "40000.00",
        weighted_value: "4000.00",
        avg_days_in_stage: 0,
      },
      {
        stage: "Proposal",
        probability: "50",
        deals: 2,
        value: "120000.00",
        weighted_value: "60000.00",
        avg_days_in_stage: 0,
      },
    ]);
    expect(pipe.totals).toEqual([
      expect.objectContaining({ currency: "INR", deals: 3, value: "160000.00", weighted_value: "64000.00" }),
    ]);
    // The rep sees only their own deal; the owner can filter to the rep.
    const repPipe = await run(rep.client, "pipeline");
    expect(pick(repPipe.rows, ["stage", "deals", "value"])).toEqual([
      { stage: "Proposal", deals: 1, value: "20000.00" },
    ]);
    const filtered = await run(o.client, "pipeline", `owner_member_id=${rep.memberId}`);
    expect(pick(filtered.rows, ["stage", "deals", "value"])).toEqual([
      { stage: "Proposal", deals: 1, value: "20000.00" },
    ]);

    const wl = await run(o.client, "win_loss");
    const byOwner = Object.fromEntries(wl.rows.map((r: any) => [r.grp, r]));
    expect(byOwner[`Owner report-org-${n}`]).toMatchObject({
      won: 1,
      won_value: "50000.00",
      lost: 0,
      win_rate: "100.0",
    });
    expect(byOwner["Ravi Rep"]).toMatchObject({ won: 0, lost: 1, lost_value: "30000.00", win_rate: "0.0" });
    expect(wl.totals).toEqual([
      expect.objectContaining({ won: 1, lost: 1, win_rate: "50.0", won_value: "50000.00" }),
    ]);
    const reasons = await run(o.client, "win_loss", `${DEC}&group_by=lost_reason`);
    expect(pick(reasons.rows, ["grp", "lost", "lost_value"])).toEqual([
      { grp: "Price", lost: 1, lost_value: "30000.00" },
    ]);
    const sources = await run(o.client, "win_loss", `${DEC}&group_by=source`);
    expect(sources.rows.map((r: any) => r.grp).sort()).toEqual(["Not set", "Referral"]);
    // Closed on 14 Dec: a period from the 15th has none.
    expect((await run(o.client, "win_loss", "from=2026-12-15&to=2026-12-31")).rows).toEqual([]);
    // The rep's win/loss shows only their own lost deal.
    expect(pick((await run(rep.client, "win_loss")).rows, ["grp", "won", "lost"])).toEqual([
      { grp: "Ravi Rep", won: 0, lost: 1 },
    ]);

    const perf = await run(o.client, "sales_performance");
    expect(perf.rows).toEqual([
      expect.objectContaining({
        salesperson: `Owner report-org-${n}`,
        deals_won: 1,
        won_value: "50000.00",
        invoiced_value: "0.00",
      }),
    ]);
    expect(perf.notes).toEqual([]);
    expect((await run(rep.client, "sales_performance")).rows).toEqual([]);
  });

  it("RPT-SAL-003 quotation conversion counts quotations by first issue date and treats lapsed sent ones as expired", async () => {
    const o = await newOrg();
    const c = await customer(o.client, "Quote Co");
    const quote = async () =>
      body(
        await o.client.post("/quotations", {
          company_id: c.id,
          items: [{ name: "Audit", quantity: "1", unit_price: "10000", tax_category_id: o.gst18 }],
        }),
      ).data;
    const [a, b, , d] = [await quote(), await quote(), await quote(), await quote()]; // the third stays draft
    for (const q of [a, b, d]) expectStatus(await o.client.post(`/quotations/${q.id}/send`, {}), 200);
    expectStatus(await o.client.post(`/quotations/${a.id}/accept`, {}), 200);
    expectStatus(await o.client.post(`/quotations/${b.id}/reject`, { reason: "Price" }), 200);

    // Each is 10,000 + 18% = 11,800.00. Sent: 3 → 35,400.00 quoted; 1 accepted → 11,800.00.
    const r = await run(o.client, "quotation_conversion");
    expect(r.rows).toEqual([
      expect.objectContaining({
        created: 4,
        sent: 3,
        open: 1,
        accepted: 1,
        rejected: 1,
        expired: 0,
        win_rate: "50.0",
        quoted_value: "35400.00",
        accepted_value: "11800.00",
      }),
    ]);
    // On 1 Feb 2027 the open one is past its validity: 1 ÷ (1 + 1 + 1) = 33.3%.
    env.clock.set(new Date("2027-02-01T06:30:00Z"));
    const later = await run(o.client, "quotation_conversion");
    expect(later.rows[0]).toMatchObject({ open: 0, expired: 1, win_rate: "33.3" });
  });
});

describe("billing reports (RPT-BIL)", () => {
  it("RPT-BIL-001 invoice and payment registers, customer revenue, receivables and ageing agree with the documents, and CSV export is audited", async () => {
    const o = await newOrg();
    const a = await customer(o.client, "Anand Exports");
    const b = await customer(o.client, "Bhoomi Foods");
    const invoice = async (companyId: string, qty: string, price: string) => {
      const draft = body(
        await o.client.post("/invoices", {
          company_id: companyId,
          payment_terms_days: 30,
          items: [{ name: "Consulting", quantity: qty, unit_price: price, tax_category_id: o.gst18 }],
        }),
      ).data;
      const issued = await o.client.post(`/invoices/${draft.id}/issue`, {});
      expectStatus(issued, 200);
      return body(issued).data.invoice;
    };
    const inv1 = await invoice(a.id, "1", "10000"); // 11,800.00
    const inv2 = await invoice(a.id, "5", "1000"); // 5,900.00
    const inv3 = await invoice(a.id, "1", "2000"); // 2,360.00, voided
    const inv4 = await invoice(b.id, "1", "1000"); // 1,180.00
    expectStatus(await o.client.post(`/invoices/${inv3.id}/void`, { reason: "Raised twice" }), 200);
    expectStatus(
      await o.client.post("/payments", {
        company_id: a.id,
        amount: "11800",
        method: "bank_transfer",
        allocations: [{ invoice_id: inv1.id, amount: "11800" }],
      }),
      201,
    );
    expectStatus(await o.client.post("/payments", { company_id: b.id, amount: "500", method: "cash" }), 201);
    // Credit 1 of 5 units on inv2: 1,000 + 18% = 1,180.00, applied to inv2 (balance 4,720.00).
    const lines = body(await o.client.get(`/invoices/${inv2.id}/creditable`)).data;
    const cn = body(
      await o.client.post(`/invoices/${inv2.id}/credit-notes`, {
        reason: "return",
        lines: [{ invoice_item_id: lines[0].invoice_item_id, quantity: "1" }],
      }),
    ).data;
    expectStatus(await o.client.post(`/credit-notes/${cn.id}/issue`, {}), 200);

    const reg = await run(o.client, "invoice_register");
    expect(reg.rows.map((r: any) => [r.number, r.status])).toEqual([
      [inv1.number, "paid"],
      [inv2.number, expect.stringMatching(/issued|partially_paid/)],
      [inv3.number, "void"],
      [inv4.number, "issued"],
    ]);
    expect(reg.link).toEqual({ key: "id", path: "/invoices/{id}" });
    // Void inv3 is listed but not totalled: taxable 10,000 + 5,000 + 1,000; tax 18% = 2,880;
    // paid 11,800; credited 1,180; balance 0 + 4,720 + 1,180 = 5,900.
    expect(reg.totals).toEqual([
      expect.objectContaining({
        number: "Total",
        currency: "INR",
        taxable: "16000.00",
        tax: "2880.00",
        total: "18880.00",
        paid: "11800.00",
        credited: "1180.00",
        balance: "5900.00",
      }),
    ]);
    expect((await run(o.client, "invoice_register", `${DEC}&company_id=${b.id}`)).rows).toHaveLength(1);
    expect((await run(o.client, "invoice_register", `${DEC}&status=void`)).totals).toEqual([]);
    // Due 13 Jan 2027: on 20 Jan the two unpaid ones are overdue.
    env.clock.set(new Date("2027-01-20T06:30:00Z"));
    const overdue = await run(o.client, "invoice_register", `${DEC}&status=overdue`);
    expect(overdue.rows.map((r: any) => r.number)).toEqual([inv2.number, inv4.number]);
    const ageing = await run(o.client, "ageing", "to=2027-01-20");
    expect(ageing.period).toEqual({ as_of: "2027-01-20" });
    // 7 days past due: both balances in 1–30 days.
    expect(pick(ageing.rows, ["customer", "current", "1_30", "outstanding"])).toEqual([
      { customer: a.name, current: "0.00", "1_30": "4720.00", outstanding: "4720.00" },
      { customer: b.name, current: "0.00", "1_30": "1180.00", outstanding: "1180.00" },
    ]);
    env.clock.set(START);

    const pays = await run(o.client, "payment_register");
    expect(pick(pays.rows, ["method", "channel", "amount", "allocated", "unallocated"])).toEqual([
      {
        method: "bank_transfer",
        channel: "Manual",
        amount: "11800.00",
        allocated: "11800.00",
        unallocated: "0.00",
      },
      { method: "cash", channel: "Manual", amount: "500.00", allocated: "0.00", unallocated: "500.00" },
    ]);
    expect(pays.totals).toEqual([
      expect.objectContaining({ amount: "12300.00", allocated: "11800.00", unallocated: "500.00" }),
    ]);
    expect((await run(o.client, "payment_register", `${DEC}&status=cash`)).rows).toHaveLength(1);

    const rev = await run(o.client, "customer_revenue");
    // A: invoiced 11,800 + 5,900; credit 1,180; net revenue 15,000 − 1,000; collected 11,800.
    expect(
      pick(rev.rows, [
        "customer",
        "invoices",
        "invoiced",
        "credited",
        "net_billed",
        "net_revenue",
        "collected",
      ]),
    ).toEqual([
      {
        customer: a.name,
        invoices: 2,
        invoiced: "17700.00",
        credited: "1180.00",
        net_billed: "16520.00",
        net_revenue: "14000.00",
        collected: "11800.00",
      },
      {
        customer: b.name,
        invoices: 1,
        invoiced: "1180.00",
        credited: "0.00",
        net_billed: "1180.00",
        net_revenue: "1000.00",
        collected: "500.00",
      },
    ]);
    expect(rev.totals).toEqual([
      expect.objectContaining({ invoiced: "18880.00", net_revenue: "15000.00", collected: "12300.00" }),
    ]);

    const recv = await run(o.client, "receivables", "to=2026-12-14");
    // B has 500.00 on account: net 1,180 − 500 = 680.
    expect(
      pick(recv.rows, ["customer", "outstanding", "overdue", "unapplied_credits", "net_balance"]),
    ).toEqual([
      {
        customer: a.name,
        outstanding: "4720.00",
        overdue: "0.00",
        unapplied_credits: "0.00",
        net_balance: "4720.00",
      },
      {
        customer: b.name,
        outstanding: "1180.00",
        overdue: "0.00",
        unapplied_credits: "500.00",
        net_balance: "680.00",
      },
    ]);
    expect(recv.totals).toEqual([
      expect.objectContaining({
        outstanding: "5900.00",
        unapplied_credits: "500.00",
        net_balance: "5400.00",
      }),
    ]);

    // CSV: label headers, the rows and then the totals, and an audit entry.
    const csv = await o.client.get(`/reports/customer_revenue?${DEC}&format=csv`);
    expectStatus(csv, 200);
    expect(csv.headers["content-type"]).toContain("text/csv");
    expect(csv.headers["content-disposition"]).toBe(
      'attachment; filename="customer-revenue-2026-12-01-to-2026-12-31.csv"',
    );
    const csvLines = csv.body
      .replace(/^\uFEFF/, "")
      .trim()
      .split(/\r?\n/);
    expect(csvLines[0]).toBe(
      "Customer,Currency,Invoices,Invoiced (with tax),Credit notes (with tax),Net billed,Net revenue (before tax),Collected (less refunds)",
    );
    expect(csvLines).toHaveLength(4);
    expect(csvLines[3]).toBe("Total,INR,3,18880.00,1180.00,17700.00,15000.00,12300.00");
    const audit = await withTenant(env.db, o.orgId, (tx) =>
      tx.query("SELECT changes FROM audit_logs WHERE action = 'report.exported'"),
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].changes).toMatchObject({ report: "customer_revenue", rows: 2 });
  });

  it("RPT-BIL-002 recurring billing turns each live plan into a monthly amount before tax", async () => {
    const o = await newOrg();
    const c = await customer(o.client, "Recurring Co");
    const line = (price: string) => ({
      name: "Support",
      quantity: "1",
      unit_price: price,
      tax_category_id: o.gst18,
    });
    const sub = async (input: Record<string, unknown>) => {
      const res = await o.client.post("/subscriptions", {
        company_id: c.id,
        contact_id: c.contactId,
        currency: "INR",
        ...input,
      });
      expectStatus(res, 201);
      return body(res).data;
    };
    await sub({ kind: "subscription", interval_unit: "month", interval_count: 1, items: [line("10000")] });
    await sub({ kind: "subscription", interval_unit: "year", interval_count: 1, items: [line("120000")] });
    await sub({ kind: "schedule", interval_unit: "month", interval_count: 3, items: [line("30000")] });
    await sub({ kind: "schedule", interval_unit: "week", interval_count: 1, items: [line("1000")] });
    const plan = body(
      await o.client.post("/subscription-plans", {
        name: "Support Gold",
        currency: "INR",
        interval_unit: "month",
        interval_count: 1,
        trial_days: 14,
        items: [line("5000")],
      }),
    ).data;
    const trial = await sub({ kind: "subscription", plan_id: plan.id });
    expect(trial.status).toBe("trialing");

    const r = await run(o.client, "recurring_billing", "from=2000-01-01&to=2026-12-31");
    // Own lines: 10,000/month + 120,000 ÷ 12 = 20,000.00.
    // Schedules: 30,000 ÷ 3 = 10,000 + 1,000 × 52 ÷ 12 = 4,333.33 → 14,333.33.
    // Support Gold: in trial, so not yet recurring revenue.
    expect(pick(r.rows, ["name", "kind", "live", "trialing", "started", "mrr"])).toEqual([
      { name: "Own lines", kind: "Subscription", live: 2, trialing: 0, started: 2, mrr: "20000.00" },
      { name: "Recurring invoices", kind: "Schedule", live: 2, trialing: 0, started: 2, mrr: "14333.33" },
      { name: "Support Gold", kind: "Subscription", live: 1, trialing: 1, started: 1, mrr: "0.00" },
    ]);
    expect(r.totals).toEqual([expect.objectContaining({ live: 5, mrr: "34333.33" })]);
  });
});
