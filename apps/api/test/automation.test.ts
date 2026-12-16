import { randomBytes } from "node:crypto";
import { gstinCheckCharacter } from "@veyra-sales/money";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { AutomationService } from "../src/modules/automation/index.js";
import { DAY, HOUR } from "../src/shared/clock.js";
import { withTenant } from "../src/shared/db.js";
import { addMember, createTestEnv, ownerWithOrg, type TestEnv } from "./helpers.js";

/**
 * Notifications and workflow automation (Phase 6c, ADR-0012). The engine runs on a real database
 * with the test clock; nothing is mocked. Outbox events are stamped by PostgreSQL (real time), so
 * tests that need "later" move the clock relative to the real time.
 */
let env: TestEnv;
let engine: AutomationService;
const START = new Date("2026-12-14T09:00:00Z");
const later = (days: number) => new Date(Math.max(Date.now(), START.getTime()) + days * DAY);
beforeAll(async () => {
  env = await createTestEnv("veyra_sales_automationtest_api", {
    WEB_PUBLIC_URL: "https://sales.example.test",
    SESSION_TTL_HOURS: "87600",
  });
  engine = new AutomationService(env.db, env.clock, "https://sales.example.test");
});
afterAll(async () => env?.close());
afterEach(() => env.clock.set(START));

type Body = { data: any; meta: any };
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
  const o = await ownerWithOrg(env.app, `auto-org-${++n}`);
  expectStatus(
    await o.client.post("/tax-registrations", {
      tax_id: gstin("29", `AAACA${String(6000 + n)}F`),
      legal_name: `Automation Test ${n} Pvt Ltd`,
      address_line1: "3 Infantry Road",
      city: "Bengaluru",
      postal_code: "560001",
      is_default: true,
    }),
    201,
  );
  const cats = body(await o.client.get("/tax-categories")).data as { id: string; name: string }[];
  return { ...o, gst18: cats.find((c) => c.name === "GST 18%")!.id };
}

async function company(c: Client, name = "Coorg") {
  const res = await c.post("/companies", {
    name: `${name} ${randomBytes(3).toString("hex")}`,
    region_code: "29",
  });
  expectStatus(res, 201);
  const co = body(res).data;
  await c.post(`/companies/${co.id}/addresses`, {
    kind: "billing",
    line1: "1 Estate Road",
    city: "Madikeri",
    region_code: "29",
    postal_code: "571201",
    country: "IN",
    is_default: true,
  });
  return co as { id: string; name: string };
}

const inbox = async (c: Client) => body(await c.get("/notifications")).data as any[];
const titles = async (c: Client) => (await inbox(c)).map((x) => x.title);
const stage = async (o: Owner, name: string) =>
  body(await o.client.get("/pipelines")).data[0].stages.find((s: any) => s.name === name).id as string;

describe("automation rules (AUT)", () => {
  it("AUT-001 lists the 9 built-in rules with defaults; only org:manage changes them; changes are audited", async () => {
    const o = await newOrg();
    const rules = body(await o.client.get("/automation/rules")).data;
    expect(rules.map((r: any) => r.key)).toEqual([
      "follow_up_due",
      "stale_deal",
      "quotation_expiring",
      "invoice_overdue",
      "customer_inactive",
      "record_assigned",
      "deal_closed",
      "quotation_answered",
      "payment_received",
    ]);
    expect(rules.find((r: any) => r.key === "stale_deal")).toMatchObject({
      enabled: true,
      email: false,
      days: 14,
    });
    expect(rules.find((r: any) => r.key === "customer_inactive")).toMatchObject({ enabled: false, days: 60 });
    expect(rules.find((r: any) => r.key === "deal_closed")).toMatchObject({ days: null, days_label: null });

    const res = await o.client.patch("/automation/rules/stale_deal", { days: 21, email: true });
    expectStatus(res, 200);
    expect(body(res).data).toMatchObject({ enabled: true, email: true, days: 21 });
    expect((await o.client.patch("/automation/rules/deal_closed", { days: 5 })).statusCode).toBe(422);
    expect((await o.client.patch("/automation/rules/nope", { enabled: false })).statusCode).toBe(404);
    expect((await o.client.patch("/automation/rules/stale_deal", { days: 0 })).statusCode).toBe(422);
    const rep = await addMember(env.app, o, "sales_rep", "Ravi Rep");
    expect((await rep.client.get("/automation/rules")).statusCode).toBe(200); // read is fine
    expect((await rep.client.patch("/automation/rules/stale_deal", { enabled: false })).statusCode).toBe(403);
    expect((await rep.client.post("/automation/run")).statusCode).toBe(403);
    const audit = await withTenant(env.db, o.orgId, (tx) =>
      tx.query("SELECT changes FROM audit_logs WHERE action = 'automation_rule.updated'"),
    );
    expect(audit.rows[0].changes).toMatchObject({ rule: "stale_deal", from: { days: 14 }, to: { days: 21 } });
  });

  it("AUT-002 event rules notify the right people once, never the person who acted, and skip old or disabled events", async () => {
    const o = await newOrg();
    const rep = await addMember(env.app, o, "sales_rep", "Ravi Rep");
    const manager = await addMember(env.app, o, "sales_manager", "Mona Manager");
    const biller = await addMember(env.app, o, "billing_manager", "Bala Biller");
    const team = body(await o.client.post("/teams", { name: "South" })).data;
    expectStatus(
      await o.client.put(`/teams/${team.id}/members`, {
        members: [
          { member_id: rep.memberId, is_manager: false },
          { member_id: manager.memberId, is_manager: true },
        ],
      }),
      200,
    );

    // The owner creates a lead for the rep, and one for themself.
    await o.client.post("/leads", {
      first_name: "Nisha",
      company_name: "Nisha Exports",
      owner_member_id: rep.memberId,
    });
    await o.client.post("/leads", { first_name: "Own" });
    // The rep wins their own deal: the rep acted, so only their team manager hears.
    const co = await company(rep.client);
    const deal = body(
      await rep.client.post("/deals", { name: "Uniforms", company_id: co.id, value: "75000" }),
    ).data;
    expectStatus(
      await rep.client.post(`/deals/${deal.id}/move`, { stage_id: await stage(o, "Closed Won") }),
      200,
    );
    // The rep sends a quotation; the owner records the customer's acceptance: the rep hears.
    const q = body(
      await rep.client.post("/quotations", {
        company_id: co.id,
        items: [{ name: "Audit", quantity: "1", unit_price: "10000", tax_category_id: o.gst18 }],
      }),
    ).data;
    expectStatus(await rep.client.post(`/quotations/${q.id}/send`, {}), 200);
    expectStatus(await o.client.post(`/quotations/${q.id}/accept`, {}), 200);
    // The owner's invoice is paid; the billing manager records it: the owner hears.
    const draft = body(
      await o.client.post("/invoices", {
        company_id: co.id,
        payment_terms_days: 30,
        items: [{ name: "Work", quantity: "1", unit_price: "5000", tax_category_id: o.gst18 }],
      }),
    ).data;
    const inv = body(await o.client.post(`/invoices/${draft.id}/issue`, {})).data.invoice;
    expectStatus(
      await biller.client.post("/payments", {
        company_id: co.id,
        amount: "2000",
        method: "upi",
        allocations: [{ invoice_id: inv.id, amount: "2000" }],
      }),
      201,
    );

    const first = await engine.runForOrg(o.orgId);
    expect(first.errors).toBe(0);
    expect(await titles(rep.client)).toEqual([
      "Quotation accepted: " + q.number,
      "Lead assigned to you: Nisha",
    ]);
    expect(await titles(manager.client)).toEqual(["Deal won: Uniforms"]);
    const ownerInbox = await inbox(o.client);
    expect(ownerInbox.map((x) => x.title)).toEqual([`Payment received for ${inv.number}`]);
    // 5,000 + 18% = 5,900; 2,000 paid → 3,900 left.
    expect(ownerInbox[0]).toMatchObject({
      rule_key: "payment_received",
      link_path: `/invoices/${inv.id}`,
      read_at: null,
    });
    expect(ownerInbox[0].body).toContain("paid INR 2000.00");
    expect(ownerInbox[0].body).toContain("Balance now INR 3900.00");
    expect(await titles(biller.client)).toEqual([]);

    // Running again changes nothing.
    const again = await engine.runForOrg(o.orgId);
    expect([again.events, again.notifications]).toEqual([0, 0]);

    // A disabled rule: the event is handled silently and not replayed when turned back on.
    expectStatus(await o.client.patch("/automation/rules/record_assigned", { enabled: false }), 200);
    await o.client.post("/leads", { first_name: "Quiet", owner_member_id: rep.memberId });
    await engine.runForOrg(o.orgId);
    expectStatus(await o.client.patch("/automation/rules/record_assigned", { enabled: true }), 200);
    await engine.runForOrg(o.orgId);
    expect(await titles(rep.client)).not.toContain("Lead assigned to you: Quiet");

    // Events found more than 48 hours after they happened are not announced.
    await o.client.post("/leads", { first_name: "Stale", owner_member_id: rep.memberId });
    env.clock.set(later(3));
    await engine.runForOrg(o.orgId);
    expect(await titles(rep.client)).not.toContain("Lead assigned to you: Stale");

    // Reassigning a deal to someone else notifies the new owner.
    env.clock.set(START);
    expectStatus(await o.client.patch(`/deals/${deal.id}`, { owner_member_id: manager.memberId }), 200);
    await engine.runForOrg(o.orgId);
    expect(await titles(manager.client)).toContain("Deal assigned to you: Uniforms");
  });

  it("AUT-003 scheduled rules: follow-up reminders, quiet deals, expiring quotations, overdue invoices and inactive customers, once each, with email copies when asked", async () => {
    const o = await newOrg();
    const rep = await addMember(env.app, o, "sales_rep", "Ravi Rep");
    const co = await company(o.client, "Kaveri");
    // A call for the rep, due 2 hours ago (clock: 14 Dec 09:00 UTC).
    expectStatus(
      await o.client.post("/activities", {
        type: "call",
        title: "Call Kaveri about renewal",
        company_id: co.id,
        assigned_member_id: rep.memberId,
        due_at: new Date(START.getTime() - 2 * HOUR).toISOString(),
      }),
      201,
    );
    // A call due tomorrow: not yet.
    await o.client.post("/activities", {
      type: "call",
      title: "Later call",
      company_id: co.id,
      assigned_member_id: rep.memberId,
      due_at: new Date(START.getTime() + DAY).toISOString(),
    });
    const r = await engine.runForOrg(o.orgId);
    expect(r.errors).toBe(0);
    expect(await titles(rep.client)).toEqual(["Overdue: Call Kaveri about renewal"]);
    expect((await inbox(rep.client))[0].body).toBe("Call due 14 Dec 2026 12:30.");

    // An invoice due in 30 days and a quotation valid for 30 days (until 13 Jan 2027).
    const draft = body(
      await o.client.post("/invoices", {
        company_id: co.id,
        payment_terms_days: 30,
        items: [{ name: "Work", quantity: "1", unit_price: "1000", tax_category_id: o.gst18 }],
      }),
    ).data;
    const inv = body(await o.client.post(`/invoices/${draft.id}/issue`, {})).data.invoice;
    const q = body(
      await o.client.post("/quotations", {
        company_id: co.id,
        items: [{ name: "Audit", quantity: "1", unit_price: "10000", tax_category_id: o.gst18 }],
      }),
    ).data;
    expectStatus(await o.client.post(`/quotations/${q.id}/send`, {}), 200);
    const quote = body(await o.client.get(`/quotations/${q.id}`)).data;
    expectStatus(await o.client.patch("/automation/rules/invoice_overdue", { email: true }), 200);

    // 11 Jan 2027: the quotation is 2 days from expiry (rule: 3 days).
    env.clock.set(new Date(Date.parse(`${quote.valid_until}T06:30:00Z`) - 2 * DAY));
    await engine.runForOrg(o.orgId);
    expect(await titles(o.client)).toContain(`Quotation expires soon: ${q.number}`);
    // 20 Jan 2027 (invoice due 13 Jan): overdue, with an email copy; the quotation has lapsed.
    env.clock.set(new Date("2027-01-20T06:30:00Z"));
    await engine.runForOrg(o.orgId);
    await engine.runForOrg(o.orgId); // once only
    const t = await titles(o.client);
    expect(t.filter((x) => x === `Invoice overdue: ${inv.number}`)).toHaveLength(1);
    expect(t).toContain(`Quotation expired without an answer: ${q.number}`);
    const mails = await withTenant(env.db, o.orgId, (tx) =>
      tx.query(
        "SELECT to_addresses, subject, body_text FROM email_messages WHERE related_type = 'notification'",
      ),
    );
    expect(mails.rows).toHaveLength(1);
    expect(mails.rows[0]).toMatchObject({
      to_addresses: [o.email],
      subject: `Invoice overdue: ${inv.number}`,
    });
    expect(mails.rows[0].body_text).toContain(`https://sales.example.test/invoices/${inv.id}`);
    expect(mails.rows[0].body_text).toContain("owes INR 1180.00, due 2027-01-13");
  });

  it("AUT-004 quiet deals and inactive customers notify once per quiet spell", async () => {
    const o = await newOrg();
    const co = await company(o.client, "Hassan");
    const deal = body(
      await o.client.post("/deals", { name: "Quiet deal", company_id: co.id, value: "9000" }),
    ).data;
    await withTenant(env.db, o.orgId, (tx) =>
      tx.query("UPDATE companies SET account_type = 'customer' WHERE id = $1", [co.id]),
    );
    expectStatus(
      await o.client.patch("/automation/rules/customer_inactive", { enabled: true, days: 10 }),
      200,
    );

    env.clock.set(later(15)); // > 14 days with no deal activity or stage move; > 10 days for the customer
    await engine.runForOrg(o.orgId);
    expect((await titles(o.client)).sort()).toEqual([
      `Customer gone quiet: ${co.name}`,
      "Deal going quiet: Quiet deal",
    ]);
    // New activity starts a new spell; 15 more quiet days notify again.
    expectStatus(
      await o.client.post("/activities", { type: "note", title: "Spoke to buyer", deal_id: deal.id }),
      201,
    );
    await withTenant(env.db, o.orgId, (tx) =>
      tx.query("UPDATE activities SET created_at = $2 WHERE deal_id = $1", [deal.id, later(15)]),
    );
    env.clock.set(later(31));
    await engine.runForOrg(o.orgId);
    const t = await titles(o.client);
    // The note on the deal also counts as contact with its customer: a new quiet spell for both.
    expect(t.filter((x) => x === "Deal going quiet: Quiet deal")).toHaveLength(2);
    expect(t.filter((x) => x === `Customer gone quiet: ${co.name}`)).toHaveLength(2);
  });
});

describe("notifications inbox (NTF)", () => {
  it("NTF-001 each member reads and marks only their own notifications", async () => {
    const o = await newOrg();
    const rep = await addMember(env.app, o, "sales_rep", "Ravi Rep");
    for (const name of ["One", "Two", "Three"])
      await o.client.post("/leads", { first_name: name, owner_member_id: rep.memberId });
    await engine.runForOrg(o.orgId);
    expect(body(await rep.client.get("/notifications/unread-count")).data).toEqual({ unread: 3 });
    const page = await rep.client.get("/notifications?limit=2");
    expect(body(page).data).toHaveLength(2);
    expect(body(page).meta.has_more).toBe(true);
    const rest = await rep.client.get(`/notifications?limit=2&cursor=${body(page).meta.next_cursor}`);
    expect(body(rest).data).toHaveLength(1);
    const [first] = body(page).data;
    // The owner cannot see or mark the rep's notifications.
    expect(await inbox(o.client)).toEqual([]);
    expectStatus(await o.client.post(`/notifications/${first.id}/read`), 404);
    expectStatus(await rep.client.post(`/notifications/${first.id}/read`), 200);
    expectStatus(await rep.client.post(`/notifications/${first.id}/read`), 200); // idempotent
    expect(body(await rep.client.get("/notifications?unread=true")).data).toHaveLength(2);
    expect(body(await rep.client.post("/notifications/read-all")).data).toEqual({ marked: 2 });
    expect(body(await rep.client.get("/notifications/unread-count")).data).toEqual({ unread: 0 });
    // Another organization sees nothing and cannot mark it.
    const other = await newOrg();
    expectStatus(await other.client.post(`/notifications/${first.id}/read`), 404);
    expectStatus(await env.app.inject({ method: "GET", url: "/api/v1/notifications" }), 401);
    // The run-now endpoint works for an owner.
    expectStatus(await o.client.post("/automation/run"), 200);
  });
});
