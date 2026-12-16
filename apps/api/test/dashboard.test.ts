import { randomBytes } from "node:crypto";
import { gstinCheckCharacter } from "@veyra-sales/money";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { DAY } from "../src/shared/clock.js";
import { withTenant } from "../src/shared/db.js";
import { addMember, createTestEnv, ownerWithOrg, type TestEnv } from "./helpers.js";

/**
 * Role-aware dashboard (Phase 6b, spec §4.1). Expected figures are worked out by hand in the
 * comments from the records each test creates. Creation times that PostgreSQL stamps with now()
 * are set directly so that the figures do not depend on the day the tests run.
 * The clock starts at 14:30 IST on Monday 14 December 2026.
 */
let env: TestEnv;
const START = new Date("2026-12-14T09:00:00Z");
beforeAll(async () => {
  env = await createTestEnv("veyra_sales_dashboardtest_api", {
    WEB_PUBLIC_URL: "https://sales.example.test",
    SESSION_TTL_HOURS: "87600",
  });
});
afterAll(async () => env?.close());
afterEach(() => env.clock.set(START));

type Body = { data: any };
const body = (res: { json(): unknown }) => res.json() as Body;
type Owner = Awaited<ReturnType<typeof ownerWithOrg>>;
type Client = Owner["client"];
function expectStatus(res: { statusCode: number; body: string }, status: number) {
  if (res.statusCode !== status) throw new Error(`expected ${status}, got ${res.statusCode}: ${res.body}`);
}
const gstin = (state: string, pan: string) => {
  const first14 = `${state}${pan}1Z`;
  return first14 + gstinCheckCharacter(first14);
};

let n = 0;
async function newOrg(): Promise<Owner & { gst18: string }> {
  const o = await ownerWithOrg(env.app, `dash-org-${++n}`);
  expectStatus(
    await o.client.post("/tax-registrations", {
      tax_id: gstin("29", `AAACD${String(8000 + n)}F`),
      legal_name: `Dashboard Test ${n} Pvt Ltd`,
      address_line1: "2 Cubbon Road",
      city: "Bengaluru",
      postal_code: "560001",
      is_default: true,
    }),
    201,
  );
  const cats = body(await o.client.get("/tax-categories")).data as { id: string; name: string }[];
  return { ...o, gst18: cats.find((c) => c.name === "GST 18%")!.id };
}

async function company(c: Client, name = "Kodagu") {
  const res = await c.post("/companies", {
    name: `${name} ${randomBytes(3).toString("hex")}`,
    region_code: "29",
  });
  expectStatus(res, 201);
  const co = body(res).data;
  await c.post(`/companies/${co.id}/addresses`, {
    kind: "billing",
    line1: "5 Coffee Road",
    city: "Madikeri",
    region_code: "29",
    postal_code: "571201",
    country: "IN",
    is_default: true,
  });
  return co as { id: string; name: string };
}

const sql = (orgId: string, text: string, params: unknown[]) =>
  withTenant(env.db, orgId, (tx) => tx.query(text, params));

const dash = async (c: Client, query = "") => {
  const res = await c.get(`/dashboard${query ? `?${query}` : ""}`);
  expectStatus(res, 200);
  return body(res).data;
};

async function stagesOf(o: Owner) {
  const stages = body(await o.client.get("/pipelines")).data[0].stages;
  return (name: string) => stages.find((s: any) => s.name === name).id as string;
}

describe("dashboard metrics (DSH)", () => {
  it("DSH-001 sales and billing metrics for the period, per currency, from hand-checked records", async () => {
    const o = await newOrg();
    const stage = await stagesOf(o);
    // Leads: 3 created on 2 Dec (one qualified, one converted on 14 Dec), 1 created in November, 1 archived.
    const lead = async (first_name: string, createdAt: string) => {
      const l = body(await o.client.post("/leads", { first_name, company_name: `${first_name} Ltd` })).data;
      await sql(o.orgId, "UPDATE leads SET created_at = $2 WHERE id = $1", [l.id, createdAt]);
      return l;
    };
    await lead("Arun", "2026-12-02T09:00:00Z");
    const q = await lead("Bela", "2026-12-02T09:00:00Z");
    const conv = await lead("Charu", "2026-12-02T09:00:00Z");
    await lead("Dev", "2026-11-20T09:00:00Z");
    const archived = await lead("Eshan", "2026-12-03T09:00:00Z");
    expectStatus(await o.client.patch(`/leads/${q.id}`, { status: "qualified" }), 200);
    expectStatus(await o.client.patch(`/leads/${conv.id}`, { status: "qualified" }), 200);
    expectStatus(
      await o.client.post(`/leads/${conv.id}/convert`, {
        company: { mode: "new" },
        contact: { mode: "new" },
      }),
      200,
    );
    await sql(o.orgId, "UPDATE leads SET archived_at = now() WHERE id = $1", [archived.id]);

    // Deals (INR unless said): open 100,000 at Proposal (50%) and 40,000 at Qualification (10%);
    // won 60,000 and 30,000, created 4 and 10 days before winning; lost 20,000; one open USD 5,000 at 50%.
    const deal = async (value: string, move?: string, extra: Record<string, unknown> = {}) => {
      const co = await company(o.client);
      const d = body(
        await o.client.post("/deals", { name: `Deal ${value}`, company_id: co.id, value, ...extra }),
      ).data;
      if (move)
        expectStatus(
          await o.client.post(`/deals/${d.id}/move`, {
            stage_id: stage(move),
            ...(move === "Closed Lost" ? { lost_reason: "Budget" } : {}),
          }),
          200,
        );
      return d;
    };
    await deal("100000", "Proposal");
    await deal("40000");
    const w1 = await deal("60000", "Closed Won");
    const w2 = await deal("30000", "Closed Won");
    await deal("20000", "Closed Lost");
    await deal("5000", "Proposal", { currency: "USD" });
    // Won at the clock (14 Dec 09:00 UTC): created 4 and 10 days earlier.
    await sql(o.orgId, "UPDATE deals SET created_at = $2 WHERE id = $1", [w1.id, "2026-12-10T09:00:00Z"]);
    await sql(o.orgId, "UPDATE deals SET created_at = $2 WHERE id = $1", [w2.id, "2026-12-04T09:00:00Z"]);

    // Invoices (INR, 18% GST, 30 days): A 11,800 paid in full; B 5,900 with 2,000 paid; C 1,180 unpaid.
    const cust = await company(o.client, "Billing");
    const invoice = async (price: string) => {
      const d = body(
        await o.client.post("/invoices", {
          company_id: cust.id,
          payment_terms_days: 30,
          items: [{ name: "Work", quantity: "1", unit_price: price, tax_category_id: o.gst18 }],
        }),
      ).data;
      const r = await o.client.post(`/invoices/${d.id}/issue`, {});
      expectStatus(r, 200);
      return body(r).data.invoice;
    };
    const a = await invoice("10000");
    const b = await invoice("5000");
    await invoice("1000");
    expectStatus(
      await o.client.post("/payments", {
        company_id: cust.id,
        amount: "13800",
        method: "bank_transfer",
        allocations: [
          { invoice_id: a.id, amount: "11800" },
          { invoice_id: b.id, amount: "2000" },
        ],
      }),
      201,
    );

    const d = await dash(o.client, "from=2026-12-01&to=2026-12-31");
    expect(d.period).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    // 4 not archived (Arun, Bela, Charu, Dev); 3 new in December; 1 of 3 converted = 33.3%.
    expect(d.leads).toEqual({ total: 4, qualified: 1, new: 3, converted: 1, conversion_rate: "33.3" });
    // Win rate 2 ÷ 3 = 66.7%; cycle (4 + 10) ÷ 2 = 7.0 days; average INR deal 90,000 ÷ 2 = 45,000.
    expect(d.deals).toMatchObject({ open: 3, won: 2, lost: 1, win_rate: "66.7", sales_cycle_days: "7.0" });
    expect(d.deals.by_currency).toEqual([
      {
        currency: "INR",
        open_deals: 2,
        pipeline_value: "140000.00",
        weighted_value: "54000.00", // 100,000 × 50% + 40,000 × 10%
        won_deals: 2,
        won_value: "90000.00",
        average_deal_size: "45000.00",
      },
      {
        currency: "USD",
        open_deals: 1,
        pipeline_value: "5000.00",
        weighted_value: "2500.00",
        won_deals: 0,
        won_value: "0.00",
        average_deal_size: null,
      },
    ]);
    expect(d.invoices).toMatchObject({ issued: 3, paid: 1, partially_paid: 1, unpaid: 1, overdue: 0 });
    // Invoiced 11,800 + 5,900 + 1,180 = 18,880; collected 13,800; outstanding 3,900 + 1,180 = 5,080.
    expect(d.invoices.by_currency).toEqual([
      {
        currency: "INR",
        invoiced: "18880.00",
        collected: "13800.00",
        outstanding: "5080.00",
        overdue: "0.00",
      },
    ]);

    // November: Dev is the only new lead; nothing won, lost or invoiced; outstanding stays as of today.
    const nov = await dash(o.client, "from=2026-11-01&to=2026-11-30");
    expect(nov.leads).toMatchObject({ new: 1, converted: 0, conversion_rate: "0.0" });
    expect(nov.deals).toMatchObject({ won: 0, lost: 0, win_rate: null, sales_cycle_days: null });
    expect(nov.invoices).toMatchObject({ issued: 0 });
    expect(nov.invoices.by_currency).toEqual([
      { currency: "INR", invoiced: "0.00", collected: "0.00", outstanding: "5080.00", overdue: "0.00" },
    ]);

    // On 20 Jan 2027 (due date 13 Jan) the two unpaid balances are overdue.
    env.clock.set(new Date("2027-01-20T06:30:00Z"));
    const jan = await dash(o.client, "from=2026-12-01&to=2026-12-31");
    expect(jan.invoices).toMatchObject({ overdue: 2 });
    expect(jan.invoices.by_currency[0]).toMatchObject({ outstanding: "5080.00", overdue: "5080.00" });

    expectStatus(await o.client.get("/dashboard?from=2026-12-31&to=2026-12-01"), 422);
    expectStatus(await o.client.get(`/dashboard?team_id=${o.orgId}`), 422);
    expectStatus(await env.app.inject({ method: "GET", url: "/api/v1/dashboard" }), 401);
  });

  it("DSH-002 shows each role only its blocks and records, and filters by owner and team", async () => {
    const o = await newOrg();
    const stage = await stagesOf(o);
    const rep1 = await addMember(env.app, o, "sales_rep", "Rep One");
    const rep2 = await addMember(env.app, o, "sales_rep", "Rep Two");
    const exec = await addMember(env.app, o, "billing_executive", "Bill Exec");
    const team = body(await o.client.post("/teams", { name: "South" })).data;
    expectStatus(
      await o.client.put(`/teams/${team.id}/members`, {
        members: [{ member_id: rep1.memberId, is_manager: false }],
      }),
      200,
    );
    for (const [c, value] of [
      [rep1.client, "10000"],
      [rep2.client, "20000"],
      [o.client, "40000"],
    ] as const) {
      const co = await company(c);
      const d = body(await c.post("/deals", { name: "D", company_id: co.id, value })).data;
      expectStatus(await c.post(`/deals/${d.id}/move`, { stage_id: stage("Proposal") }), 200);
    }

    const all = await dash(o.client);
    expect(all.deals.by_currency[0]).toMatchObject({ open_deals: 3, pipeline_value: "70000.00" });
    const r1 = await dash(rep1.client);
    expect(r1.deals.by_currency[0]).toMatchObject({ open_deals: 1, pipeline_value: "10000.00" });
    expect(r1.invoices).not.toBeNull(); // reps read their own invoices
    const byOwner = await dash(o.client, `owner_member_id=${rep2.memberId}`);
    expect(byOwner.deals.by_currency[0]).toMatchObject({ open_deals: 1, pipeline_value: "20000.00" });
    const byTeam = await dash(o.client, `team_id=${team.id}`);
    expect(byTeam.deals.by_currency[0]).toMatchObject({ open_deals: 1, pipeline_value: "10000.00" });
    // A filter cannot widen a rep's scope: rep1 asking for rep2's deals sees none.
    expect((await dash(rep1.client, `owner_member_id=${rep2.memberId}`)).deals.by_currency).toEqual([]);

    // A billing executive has no lead or deal access: those blocks are absent, billing is present.
    const e = await dash(exec.client);
    expect(e.leads).toBeNull();
    expect(e.deals).toBeNull();
    expect(e.actions.stale_deals).toBeNull();
    expect(e.invoices).not.toBeNull();
    expect(e.actions.overdue_invoices).toEqual({ count: 0, items: [] });
  });
});

describe("dashboard action center (DSH-ACT)", () => {
  it("DSH-ACT-001 lists deals without a next step, stale deals, recent wins, quotations awaiting answer and invoices due soon or overdue", async () => {
    const o = await newOrg();
    const stage = await stagesOf(o);
    const co = await company(o.client);
    const mk = async (name: string, value: string) =>
      body(await o.client.post("/deals", { name, company_id: co.id, value })).data;
    const planned = await mk("Planned", "50000");
    await mk("Idle", "80000");
    const won = await mk("Won", "25000");
    expectStatus(await o.client.post(`/deals/${won.id}/move`, { stage_id: stage("Closed Won") }), 200);
    expectStatus(
      await o.client.post("/activities", {
        type: "call",
        title: "Pricing call",
        deal_id: planned.id,
        due_at: "2026-12-18T05:00:00Z",
      }),
      201,
    );

    const q = body(
      await o.client.post("/quotations", {
        company_id: co.id,
        items: [{ name: "Audit", quantity: "1", unit_price: "10000", tax_category_id: o.gst18 }],
      }),
    ).data;
    expectStatus(await o.client.post(`/quotations/${q.id}/send`, {}), 200);
    const draft = body(
      await o.client.post("/invoices", {
        company_id: co.id,
        payment_terms_days: 5, // due 19 Dec: within 7 days
        items: [{ name: "Work", quantity: "1", unit_price: "1000", tax_category_id: o.gst18 }],
      }),
    ).data;
    const inv = body(await o.client.post(`/invoices/${draft.id}/issue`, {})).data.invoice;

    const d = await dash(o.client);
    expect(d.actions.deals_without_next_activity.items.map((x: any) => x.name)).toEqual(["Idle"]);
    expect(d.actions.deals_without_next_activity.count).toBe(1);
    expect(d.actions.recently_won.items).toEqual([
      expect.objectContaining({ id: won.id, value: "25000.00" }),
    ]);
    expect(d.actions.quotations_awaiting_response.items).toEqual([
      expect.objectContaining({ id: q.id, total: "11800.00", company: co.name }),
    ]);
    expect(d.actions.invoices_due_soon.items).toEqual([
      expect.objectContaining({ id: inv.id, due_date: "2026-12-19", balance: "1180.00" }),
    ]);
    expect(d.actions.overdue_invoices.count).toBe(0);
    expect(d.actions.stale_deals.count).toBe(0); // everything moved or was touched today

    // 30 days later: the win is no longer recent, both open deals are stale (the call was planned,
    // not done), the quotation has lapsed and the invoice is 25 days overdue.
    env.clock.set(new Date(Math.max(Date.now(), START.getTime()) + 30 * DAY));
    const later = await dash(o.client);
    expect(later.actions.recently_won.count).toBe(0);
    expect(later.actions.stale_deals.items.map((x: any) => x.name)).toEqual(["Idle", "Planned"]);
    expect(later.actions.quotations_awaiting_response.count).toBe(0);
    expect(later.actions.invoices_due_soon.count).toBe(0);
    expect(later.actions.overdue_invoices.items).toEqual([expect.objectContaining({ id: inv.id })]);
    expect(later.actions.overdue_invoices.items[0].days_overdue).toBeGreaterThanOrEqual(25);
    // Completing the call counts as activity: the planned deal is no longer stale.
    const acts = body(await o.client.get(`/activities?deal_id=${planned.id}`)).data;
    expectStatus(await o.client.post(`/activities/${acts[0].id}/complete`, { outcome: "Agreed price" }), 200);
    const after = await dash(o.client);
    expect(after.actions.stale_deals.items.map((x: any) => x.name)).toEqual(["Idle"]);
  });
});
