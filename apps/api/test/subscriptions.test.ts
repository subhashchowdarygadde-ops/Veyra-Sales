import { randomBytes } from "node:crypto";
import { Decimal, gstinCheckCharacter } from "@veyra-sales/money";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { InvoiceService, ReminderService } from "../src/modules/billing/index.js";
import { SubscriptionService, schedule } from "../src/modules/subscription/index.js";
import { withTenant } from "../src/shared/db.js";
import { addMember, createTestEnv, ownerWithOrg, type TestEnv } from "./helpers.js";

/**
 * Recurring billing (Phase 5c, spec Module J): plans, subscriptions and recurring invoice
 * schedules; trials, terms and renewal, pause and resume, cancellation now or at period end,
 * proration, failed-payment handling with a retry schedule, and the billing history. Invoices are
 * raised by the same engine the background job runs (`runDue`), on a test clock, against a real
 * PostgreSQL database.
 */
let env: TestEnv;
let svc: SubscriptionService;
const WEB = "https://sales.example.test";
// 31 January 2027, 12:00 in India: month-end anchors are the hard case.
const NOW = new Date("2027-01-31T06:30:00Z");
const DAY = 86_400_000;

beforeAll(async () => {
  env = await createTestEnv("veyra_sales_subscriptions_api", {
    WEB_PUBLIC_URL: WEB,
    SESSION_TTL_HOURS: "8760",
  });
  svc = new SubscriptionService(env.db, env.clock, new InvoiceService(env.db, env.clock, WEB), WEB);
});
afterAll(async () => {
  await env?.close();
});
beforeEach(() => env.clock.set(NOW));

type Body = {
  data: any;
  error?: { code: string; message: string; details: { field?: string; code: string; message: string }[] };
};
const body = (res: { json(): unknown }) => res.json() as Body;
type Owner = Awaited<ReturnType<typeof ownerWithOrg>>;
function expectStatus(res: { statusCode: number; body: string }, status: number) {
  if (res.statusCode !== status) throw new Error(`expected ${status}, got ${res.statusCode}: ${res.body}`);
}
const gstin = (state: string, pan: string) => {
  const first14 = `${state}${pan}1Z`;
  return first14 + gstinCheckCharacter(first14);
};
/** Move the test clock to 12:00 IST on a date. */
const at = (date: string) => env.clock.set(new Date(`${date}T06:30:00Z`));

let n = 0;
async function newOrg(): Promise<Owner & { gst18: string; gst5: string }> {
  const o = await ownerWithOrg(env.app, `sub-org-${++n}`);
  expectStatus(
    await o.client.post("/tax-registrations", {
      tax_id: gstin("29", `AAACS${String(5000 + n)}F`),
      legal_name: `Recurring Test ${n} Pvt Ltd`,
      address_line1: "7 Cunningham Road",
      city: "Bengaluru",
      postal_code: "560052",
      is_default: true,
    }),
    201,
  );
  const cats = body(await o.client.get("/tax-categories")).data as { id: string; name: string }[];
  return {
    ...o,
    gst18: cats.find((c) => c.name === "GST 18%")!.id,
    gst5: cats.find((c) => c.name === "GST 5%")!.id,
  };
}

async function customer(o: Owner, opts: { address?: boolean; email?: boolean } = {}) {
  const c = body(
    await o.client.post("/companies", {
      name: `${["Nandi", "Kodachadri", "Kudremukh", "Mullayanagiri", "Brahmagiri"][++n % 5]} ${randomBytes(3).toString("hex")} Ltd`,
      region_code: "29",
    }),
  ).data;
  if (opts.address !== false)
    await o.client.post(`/companies/${c.id}/addresses`, {
      kind: "billing",
      line1: "12 Lavelle Road",
      city: "Bengaluru",
      region_code: "29",
      postal_code: "560001",
      country: "IN",
      is_default: true,
    });
  let contactId: string | null = null;
  if (opts.email !== false)
    contactId = body(
      await o.client.post("/contacts", {
        first_name: "Divya",
        last_name: "Nair",
        email: `divya.${n}@customer.test`,
        company_id: c.id,
        is_primary: true,
      }),
    ).data.id;
  return { id: c.id as string, contactId, email: `divya.${n}@customer.test` };
}

const line = (o: { gst18: string }, unitPrice = "10000", quantity = "1") => ({
  name: "Managed support",
  quantity,
  unit_price: unitPrice,
  tax_category_id: o.gst18,
});

async function subscribe(o: Owner, input: Record<string, unknown>) {
  const res = await o.client.post("/subscriptions", input);
  expectStatus(res, 201);
  return body(res).data;
}
const getSub = async (o: Owner, id: string) => body(await o.client.get(`/subscriptions/${id}`)).data;
const events = async (o: Owner, id: string) =>
  (await getSub(o, id)).events.map((e: { event: string }) => e.event);

describe("billing calendar and proration (SUB-UNIT)", () => {
  it("SUB-UNIT-001 periods count from the anchor and keep its day where the month has it", () => {
    const monthly = { unit: "month", count: 1 } as const;
    expect([0, 1, 2, 3].map((i) => schedule.periodStart("2027-01-31", monthly, i))).toEqual([
      "2027-01-31",
      "2027-02-28",
      "2027-03-31",
      "2027-04-30",
    ]);
    expect(schedule.periodStart("2028-01-31", monthly, 1)).toBe("2028-02-29"); // leap year
    expect(schedule.periodStart("2028-02-29", { unit: "year", count: 1 }, 1)).toBe("2029-02-28");
    expect(schedule.periodStart("2027-11-15", { unit: "month", count: 3 }, 1)).toBe("2028-02-15");
    expect(schedule.periodStart("2027-01-01", { unit: "week", count: 2 }, 3)).toBe("2027-02-12");
    expect(schedule.periodOf("2027-01-31", monthly, 1)).toEqual({ start: "2027-02-28", end: "2027-03-31" });
    expect(schedule.formatPeriod("2027-01-31", "2027-02-28")).toBe("31 Jan 2027 – 27 Feb 2027");
    expect(schedule.describeFrequency({ unit: "month", count: 3 })).toBe("Quarterly");
  });

  it("SUB-UNIT-002 prorates increases per tax category by remaining days and never refunds decreases", () => {
    const period = { start: "2027-01-31", end: "2027-02-28" }; // 28 days
    const share = schedule.remainingShare(period, "2027-02-14");
    expect([share.remaining, share.total, share.factor.toString()]).toEqual([14, 28, "0.5"]);
    expect(schedule.remainingShare(period, "2027-01-20").remaining).toBe(28);
    expect(schedule.remainingShare(period, "2027-03-01").remaining).toBe(0);
    const a = (q: string, p: string, cat: string) => ({
      name: "x",
      quantity: q,
      unit_price: p,
      tax_category_id: cat,
    });
    const lines = schedule.prorationLines(
      [a("1", "10000", "c18"), a("2", "500", "c5")],
      [a("3", "10000", "c18"), a("1", "500", "c5")],
      "INR",
      share,
      "14 Feb – 27 Feb",
    );
    // +20,000 at 18% for half the period = 10,000.00; the 5% line went down: nothing.
    expect(lines).toEqual([
      expect.objectContaining({ unit_price: "10000.00", quantity: "1", tax_category_id: "c18" }),
    ]);
    // One third of a period, in yen (no minor units), rounded half up.
    const third = schedule.remainingShare({ start: "2027-01-01", end: "2027-01-31" }, "2027-01-21");
    const yen = schedule.prorationLines([], [a("1", "1000", "c")], "JPY", third, "x");
    expect(yen[0]!.unit_price).toBe("333");
    expect(
      schedule
        .lineNet({ ...a("3", "99.99", "c"), discount: { type: "percent", value: "10" } }, "INR")
        .toString(),
    ).toBe(new Decimal("269.97").toString());
  });
});

describe("plans (SUB-PLAN)", () => {
  it("SUB-PLAN-001 creates, lists and archives plans; name unique; currency and frequency fixed; needs product write", async () => {
    const o = await newOrg();
    const res = await o.client.post("/subscription-plans", {
      name: "Support Gold",
      currency: "INR",
      interval_unit: "month",
      interval_count: 1,
      trial_days: 14,
      items: [line(o, "10000")],
    });
    expectStatus(res, 201);
    const plan = body(res).data;
    expect(plan).toMatchObject({
      frequency_label: "Monthly",
      amount_before_tax: "10000.00",
      status: "active",
    });
    const dup = await o.client.post("/subscription-plans", {
      name: "support gold",
      currency: "INR",
      interval_unit: "month",
      interval_count: 1,
      items: [line(o)],
    });
    expectStatus(dup, 422);
    expect(body(dup).error!.details[0]).toMatchObject({ field: "name", code: "duplicate" });
    expectStatus(await o.client.patch(`/subscription-plans/${plan.id}`, { interval_count: 3 }), 422);
    const badCat = await o.client.post("/subscription-plans", {
      name: "Broken",
      currency: "INR",
      interval_unit: "year",
      interval_count: 1,
      items: [{ ...line(o), tax_category_id: "00000000-0000-7000-8000-000000000000" }],
    });
    expect(body(badCat).error!.details[0]).toMatchObject({ field: "items.0.tax_category_id" });
    const exec = await addMember(env.app, o, "billing_executive", "Plan Exec");
    expectStatus(
      await exec.client.post("/subscription-plans", {
        name: "Nope",
        currency: "INR",
        interval_unit: "month",
        interval_count: 1,
        items: [line(o)],
      }),
      403,
    );
    expect(body(await exec.client.get("/subscription-plans")).data).toHaveLength(1);
    expectStatus(await o.client.patch(`/subscription-plans/${plan.id}`, { status: "archived" }), 200);
    const c = await customer(o);
    const onArchived = await o.client.post("/subscriptions", {
      kind: "subscription",
      company_id: c.id,
      plan_id: plan.id,
    });
    expect(body(onArchived).error!.details[0]).toMatchObject({ field: "plan_id", code: "archived" });
  });
});

describe("subscriptions (SUB)", () => {
  it("SUB-001 bills in advance on each period's first day, once per period, from a month-end anchor, and emails the invoice", async () => {
    const o = await newOrg();
    const c = await customer(o);
    const sub = await subscribe(o, {
      kind: "subscription",
      company_id: c.id,
      contact_id: c.contactId,
      currency: "INR",
      interval_unit: "month",
      interval_count: 1,
      items: [line(o)],
      auto_email: true,
    });
    expect(sub).toMatchObject({
      status: "active",
      next_billing_date: "2027-01-31",
      amount_before_tax: "10000.00",
      frequency_label: "Monthly",
    });
    expect(sub.upcoming.map((u: { label: string }) => u.label)).toEqual([
      "31 Jan 2027 – 27 Feb 2027",
      "28 Feb 2027 – 30 Mar 2027",
      "31 Mar 2027 – 29 Apr 2027",
    ]);
    const first = await svc.runDue();
    expect(first.invoices).toBeGreaterThanOrEqual(1);
    await svc.runDue(); // same day again: nothing more
    let s = await getSub(o, sub.id);
    expect(s.invoices).toHaveLength(1);
    expect(s.invoices[0]).toMatchObject({
      kind: "period",
      period_start: "2027-01-31",
      period_end: "2027-02-28",
      status: "issued",
      grand_total: "11800.00",
      issue_date: "2027-01-31",
    });
    expect(s).toMatchObject({
      current_period_start: "2027-01-31",
      current_period_end: "2027-02-28",
      next_billing_date: "2027-02-28",
    });
    const inv = body(await o.client.get(`/invoices/${s.invoices[0].invoice_id}`)).data;
    expect(inv.items[0].description).toBe("Service period: 31 Jan 2027 – 27 Feb 2027");
    const emails = await withTenant(
      env.db,
      o.orgId,
      async (tx) =>
        (await tx.query("SELECT to_addresses FROM email_messages WHERE related_id = $1", [inv.id])).rows,
    );
    expect(emails).toEqual([{ to_addresses: [c.email] }]);

    at("2027-02-27");
    await svc.runDue();
    expect((await getSub(o, sub.id)).invoices).toHaveLength(1);
    at("2027-02-28");
    await svc.runDue();
    at("2027-03-31");
    await svc.runDue();
    s = await getSub(o, sub.id);
    expect(s.invoices.map((i: { period_start: string }) => i.period_start)).toEqual([
      "2027-03-31",
      "2027-02-28",
      "2027-01-31",
    ]);
    expect(s.occurrences).toBe(3);
    // History: the system raised them; audit names the system.
    expect(
      s.events.filter(
        (e: { event: string; actor_type: string }) =>
          e.event === "invoice_generated" && e.actor_type === "system",
      ),
    ).toHaveLength(3);
    const audit = body(await o.client.get("/audit-logs?entity_type=subscription")).data;
    expect(
      audit.find((a: { action: string }) => a.action === "subscription.invoice_generated"),
    ).toMatchObject({ actor_type: "system" });
    // After downtime the job catches up period by period, each once.
    at("2027-06-15");
    await svc.runDue();
    s = await getSub(o, sub.id);
    expect(s.invoices.map((i: { period_start: string }) => i.period_start).slice(0, 3)).toEqual([
      "2027-05-31",
      "2027-04-30",
      "2027-03-31",
    ]);
    expect(s.next_billing_date).toBe("2027-06-30");
  });

  it("SUB-002 a trial bills nothing until it ends; a cancelled trial never bills", async () => {
    const o = await newOrg();
    const c = await customer(o);
    const plan = body(
      await o.client.post("/subscription-plans", {
        name: "Analytics Pro",
        currency: "INR",
        interval_unit: "month",
        interval_count: 1,
        trial_days: 14,
        items: [line(o, "2500")],
      }),
    ).data;
    const sub = await subscribe(o, { kind: "subscription", company_id: c.id, plan_id: plan.id });
    expect(sub).toMatchObject({
      status: "trialing",
      name: "Analytics Pro",
      trial_end: "2027-02-14",
      next_billing_date: "2027-02-14",
    });
    await svc.runDue();
    expect((await getSub(o, sub.id)).invoices).toHaveLength(0);
    expectStatus(await o.client.post(`/subscriptions/${sub.id}/pause`, {}), 409);
    at("2027-02-14");
    await svc.runDue();
    const s = await getSub(o, sub.id);
    expect(s.status).toBe("active");
    expect(s.invoices[0]).toMatchObject({
      period_start: "2027-02-14",
      period_end: "2027-03-14",
      grand_total: "2950.00",
    });
    expect(s.events.map((e: { event: string }) => e.event)).toEqual(
      expect.arrayContaining(["created", "trial_started", "trial_ended", "invoice_generated"]),
    );

    at("2027-01-31");
    const other = await subscribe(o, { kind: "subscription", company_id: c.id, plan_id: plan.id });
    expectStatus(
      await o.client.post(`/subscriptions/${other.id}/cancel`, { at_period_end: true, reason: "Not needed" }),
      200,
    );
    at("2027-03-01");
    await svc.runDue();
    const cancelled = await getSub(o, other.id);
    expect(cancelled).toMatchObject({
      status: "cancelled",
      cancel_reason: "Not needed",
      next_billing_date: null,
    });
    expect(cancelled.invoices).toHaveLength(0);
  });

  it("SUB-003 pause stops billing; resuming continues the paid period or restarts the calendar; resume_on resumes by itself", async () => {
    const o = await newOrg();
    const c = await customer(o);
    const sub = await subscribe(o, {
      kind: "subscription",
      company_id: c.id,
      currency: "INR",
      interval_unit: "month",
      interval_count: 1,
      items: [line(o)],
    });
    await svc.runDue();
    at("2027-02-05");
    expectStatus(await o.client.post(`/subscriptions/${sub.id}/pause`, {}), 200);
    // Resumed within the period already invoiced: the next invoice stays on 28 February.
    const back = body(await o.client.post(`/subscriptions/${sub.id}/resume`, {})).data;
    expect(back).toMatchObject({ status: "active", next_billing_date: "2027-02-28" });
    expectStatus(await o.client.post(`/subscriptions/${sub.id}/pause`, {}), 200);
    at("2027-03-10");
    await svc.runDue();
    expect((await getSub(o, sub.id)).invoices).toHaveLength(1);
    const resumed = body(await o.client.post(`/subscriptions/${sub.id}/resume`, {})).data;
    expect(resumed).toMatchObject({ status: "active", next_billing_date: "2027-03-10" });
    await svc.runDue();
    expect((await getSub(o, sub.id)).invoices[0]).toMatchObject({
      period_start: "2027-03-10",
      period_end: "2027-04-10",
    });

    // Automatic resume.
    at("2027-03-15");
    expectStatus(await o.client.post(`/subscriptions/${sub.id}/pause`, { resume_on: "2027-03-15" }), 422);
    expectStatus(await o.client.post(`/subscriptions/${sub.id}/pause`, { resume_on: "2027-05-01" }), 200);
    at("2027-04-30");
    await svc.runDue();
    expect((await getSub(o, sub.id)).status).toBe("paused");
    at("2027-05-01");
    await svc.runDue();
    const auto = await getSub(o, sub.id);
    // Resumed; and past due at once, because nobody paid the earlier invoices in this test.
    expect(auto).toMatchObject({ status: "past_due", resume_on: null, paused_at: null });
    expect(auto.events.map((e: { event: string }) => e.event)).toEqual(
      expect.arrayContaining(["resumed", "invoice_generated", "past_due"]),
    );
    expect(auto.invoices[0]).toMatchObject({ period_start: "2027-05-01" });
  });

  it("SUB-004 cancellation at period end can be withdrawn; immediate cancellation is final", async () => {
    const o = await newOrg();
    const c = await customer(o);
    const sub = await subscribe(o, {
      kind: "subscription",
      company_id: c.id,
      currency: "INR",
      interval_unit: "month",
      interval_count: 1,
      items: [line(o)],
    });
    await svc.runDue();
    const scheduled = body(
      await o.client.post(`/subscriptions/${sub.id}/cancel`, { at_period_end: true }),
    ).data;
    expect(scheduled).toMatchObject({ status: "active", cancel_at_period_end: true, upcoming: [] });
    expectStatus(await o.client.post(`/subscriptions/${sub.id}/undo-cancel`, {}), 200);
    expectStatus(await o.client.post(`/subscriptions/${sub.id}/cancel`, { reason: "Customer left" }), 200);
    at("2027-03-01");
    await svc.runDue();
    const s = await getSub(o, sub.id);
    expect(s).toMatchObject({ status: "cancelled", cancel_reason: "Customer left" });
    expect(s.invoices).toHaveLength(1);
    expectStatus(await o.client.post(`/subscriptions/${sub.id}/resume`, {}), 409);
    expectStatus(await o.client.post(`/subscriptions/${sub.id}/cancel`, {}), 409);
    expect(await events(o, sub.id)).toEqual(
      expect.arrayContaining(["cancel_scheduled", "cancel_unscheduled", "cancelled"]),
    );
  });

  it("SUB-005 a term renews automatically, or expires without renewal", async () => {
    const o = await newOrg();
    const c = await customer(o);
    const base = {
      kind: "subscription",
      company_id: c.id,
      currency: "INR",
      interval_unit: "month",
      interval_count: 1,
      items: [line(o)],
      term_periods: 2,
    };
    const renewing = await subscribe(o, base);
    const ending = await subscribe(o, { ...base, auto_renew: false });
    expect(renewing.term_end).toBe("2027-03-31");
    for (const d of ["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30"]) {
      at(d);
      await svc.runDue();
    }
    const r = await getSub(o, renewing.id);
    // Renewed (and past due: the test leaves the invoices unpaid).
    expect(r).toMatchObject({ status: "past_due", renewals: 1, term_end: "2027-05-31" });
    expect(r.invoices).toHaveLength(4);
    const e = await getSub(o, ending.id);
    expect(e).toMatchObject({ status: "expired", next_billing_date: null });
    expect(e.invoices).toHaveLength(2);
    expect(e.events.map((x: { event: string }) => x.event)).toContain("expired");
  });

  it("SUB-006 an increase mid-period is invoiced for the remaining days; a change for the next period waits", async () => {
    const o = await newOrg();
    const c = await customer(o);
    const sub = await subscribe(o, {
      kind: "subscription",
      company_id: c.id,
      currency: "INR",
      interval_unit: "month",
      interval_count: 1,
      items: [line(o)],
    });
    await svc.runDue(); // 31 Jan – 27 Feb, 28 days
    at("2027-02-14");
    const res = await o.client.put(`/subscriptions/${sub.id}/items`, {
      items: [line(o, "10000", "3")],
      proration: "now",
    });
    expectStatus(res, 200);
    const changed = body(res).data;
    expect(changed.proration_invoice_id).toBeTruthy();
    const pr = body(await o.client.get(`/invoices/${changed.proration_invoice_id}`)).data;
    // +20,000 for 14 of 28 days = 10,000.00 + 18% GST.
    expect(pr).toMatchObject({ status: "issued", subtotal: "10000.00", grand_total: "11800.00" });
    expect(pr.items[0].name).toBe("Proration: 14 Feb 2027 – 27 Feb 2027");
    expect(changed.invoices.find((i: { kind: string }) => i.kind === "proration")).toMatchObject({
      period_start: "2027-02-14",
      period_end: "2027-02-28",
    });

    // A decrease for the next period: stored as pending, applied on 28 February.
    const down = body(
      await o.client.put(`/subscriptions/${sub.id}/items`, {
        items: [line(o, "10000", "2")],
        proration: "next_period",
      }),
    ).data;
    expect(down.items[0].quantity).toBe("3");
    expect(down.pending_items[0].quantity).toBe("2");
    at("2027-02-28");
    await svc.runDue();
    const s = await getSub(o, sub.id);
    expect(s.items[0].quantity).toBe("2");
    expect(s.pending_items).toBeNull();
    expect(
      s.invoices.find(
        (i: { period_start: string; kind: string }) => i.kind === "period" && i.period_start === "2027-02-28",
      ),
    ).toMatchObject({
      grand_total: "23600.00",
    });
  });

  it("SUB-007 failed payments: past due, payment requests on the retry days, then the final action; paying makes it active again", async () => {
    const o = await newOrg();
    const c = await customer(o);
    const base = {
      kind: "subscription",
      company_id: c.id,
      contact_id: c.contactId,
      currency: "INR",
      interval_unit: "month",
      interval_count: 1,
      items: [line(o)],
      payment_terms_days: 5,
      dunning_retry_days: [1, 3],
    };
    const cancels = await subscribe(o, { ...base, dunning_final_action: "cancel" });
    const recovers = await subscribe(o, base);
    await svc.runDue(); // invoices due 5 February
    at("2027-02-05");
    await svc.runDue();
    expect((await getSub(o, cancels.id)).status).toBe("active");
    at("2027-02-06");
    await svc.runDue();
    await svc.runDue();
    let s = await getSub(o, cancels.id);
    expect(s).toMatchObject({ status: "past_due", past_due_since: "2027-02-05" });
    expect(s.payment_requests).toHaveLength(1);
    const requestEmails = await withTenant(
      env.db,
      o.orgId,
      async (tx) =>
        (
          await tx.query(
            "SELECT subject, body_text FROM email_messages WHERE subject LIKE 'Payment due:%' AND related_id = $1",
            [s.invoices[0].invoice_id],
          )
        ).rows,
    );
    expect(requestEmails).toHaveLength(1);
    expect(requestEmails[0].body_text).toContain("/i/");
    // The general reminder schedule leaves subscription invoices to the subscription's own.
    await new ReminderService(env.db, env.clock, WEB).runScheduled();
    const general = await withTenant(
      env.db,
      o.orgId,
      async (tx) =>
        (
          await tx.query("SELECT count(*)::int AS n FROM invoice_reminders WHERE invoice_id = $1", [
            s.invoices[0].invoice_id,
          ])
        ).rows[0].n,
    );
    expect(general).toBe(0);

    at("2027-02-08");
    await svc.runDue();
    expect((await getSub(o, cancels.id)).payment_requests).toHaveLength(2);
    at("2027-02-14");
    await svc.runDue();
    expect((await getSub(o, cancels.id)).status).toBe("past_due");
    at("2027-02-15"); // due + last retry (3) + 7 days
    await svc.runDue();
    s = await getSub(o, cancels.id);
    expect(s.status).toBe("cancelled");
    expect(s.events.map((e: { event: string }) => e.event)).toEqual(
      expect.arrayContaining(["past_due", "payment_request_sent", "cancelled"]),
    );

    // The other one: the customer pays, and the next run makes it active again.
    const r = await getSub(o, recovers.id);
    expect(r.status).toBe("past_due");
    expectStatus(
      await o.client.post("/payments", {
        company_id: c.id,
        amount: "11800.00",
        method: "upi",
        allocations: [{ invoice_id: r.invoices[0].invoice_id, amount: "11800.00" }],
      }),
      201,
    );
    await svc.runDue();
    const after = await getSub(o, recovers.id);
    expect(after).toMatchObject({ status: "active", past_due_since: null });
    expect(after.events.map((e: { event: string }) => e.event)).toContain("payment_recovered");
  });

  it("SUB-008 a recurring invoice schedule repeats until its count or end date; drafts when review is wanted; no dunning", async () => {
    const o = await newOrg();
    const c = await customer(o);
    const quarterly = await subscribe(o, {
      kind: "schedule",
      name: "Quarterly maintenance",
      company_id: c.id,
      currency: "INR",
      interval_unit: "month",
      interval_count: 3,
      items: [line(o, "30000")],
      max_occurrences: 2,
      auto_issue: false,
    });
    expect(quarterly.frequency_label).toBe("Quarterly");
    await svc.runDue();
    at("2027-04-30");
    await svc.runDue();
    at("2027-07-31");
    await svc.runDue();
    const s = await getSub(o, quarterly.id);
    expect(s.status).toBe("completed");
    expect(
      s.invoices.map((i: { status: string; period_start: string }) => [i.period_start, i.status]),
    ).toEqual([
      ["2027-04-30", "draft"],
      ["2027-01-31", "draft"],
    ]);
    // Contract features are refused for schedules.
    at("2027-01-31");
    const bad = await o.client.post("/subscriptions", {
      kind: "schedule",
      company_id: c.id,
      currency: "INR",
      interval_unit: "month",
      interval_count: 1,
      items: [line(o)],
      trial_days: 7,
    });
    expectStatus(bad, 422);
    const weekly = await subscribe(o, {
      kind: "schedule",
      company_id: c.id,
      currency: "INR",
      interval_unit: "week",
      interval_count: 1,
      items: [line(o, "1000")],
      end_date: "2027-02-14",
      payment_terms_days: 0,
    });
    for (const d of ["2027-01-31", "2027-02-07", "2027-02-14", "2027-02-21", "2027-03-01"]) {
      at(d);
      await svc.runDue();
    }
    const w = await getSub(o, weekly.id);
    expect(w.status).toBe("completed");
    expect(w.invoices).toHaveLength(3);
    expect(w.payment_requests).toHaveLength(0);
  });

  it("SUB-009 concurrent runs and Bill now raise each period once", async () => {
    const o = await newOrg();
    const c = await customer(o);
    const sub = await subscribe(o, {
      kind: "subscription",
      company_id: c.id,
      currency: "INR",
      interval_unit: "month",
      interval_count: 1,
      items: [line(o)],
    });
    const results = await Promise.all([
      svc.runDue(),
      svc.runDue(),
      o.client.post(`/subscriptions/${sub.id}/bill-now`, {}),
      svc.runDue(),
    ]);
    expectStatus(results[2] as { statusCode: number; body: string }, 200);
    const s = await getSub(o, sub.id);
    expect(s.invoices).toHaveLength(1);
    const count = await withTenant(
      env.db,
      o.orgId,
      async (tx) =>
        (await tx.query("SELECT count(*)::int AS n FROM invoices WHERE company_id = $1", [c.id])).rows[0].n,
    );
    expect(count).toBe(1);
  });

  it("SUB-010 record scope, permissions and tenant isolation", async () => {
    const o = await newOrg();
    const c = await customer(o);
    const sub = await subscribe(o, {
      kind: "subscription",
      company_id: c.id,
      currency: "INR",
      interval_unit: "month",
      interval_count: 1,
      items: [line(o)],
    });
    const viewer = await addMember(env.app, o, "viewer", "Sub Viewer");
    expect(body(await viewer.client.get(`/subscriptions/${sub.id}`)).data.id).toBe(sub.id);
    expectStatus(await viewer.client.post(`/subscriptions/${sub.id}/pause`, {}), 403);
    expectStatus(
      await viewer.client.post("/subscriptions", {
        kind: "subscription",
        company_id: c.id,
        items: [line(o)],
      }),
      403,
    );
    // A sales rep sees only their own invoices, so not this subscription.
    const rep = await addMember(env.app, o, "sales_rep", "Sub Rep");
    expectStatus(await rep.client.get(`/subscriptions/${sub.id}`), 404);
    expect(body(await rep.client.get("/subscriptions")).data).toHaveLength(0);
    // A billing executive can run subscriptions.
    const exec = await addMember(env.app, o, "billing_executive", "Sub Exec");
    expectStatus(await exec.client.post(`/subscriptions/${sub.id}/pause`, {}), 200);
    // Another organization cannot see or act on it.
    const other = await newOrg();
    expectStatus(await other.client.get(`/subscriptions/${sub.id}`), 404);
    expectStatus(await other.client.post(`/subscriptions/${sub.id}/resume`, {}), 404);
    const foreign = await other.client.post("/subscriptions", {
      kind: "subscription",
      company_id: c.id,
      currency: "INR",
      interval_unit: "month",
      interval_count: 1,
      items: [line(other)],
    });
    expectStatus(foreign, 422);
  });

  it("SUB-011 an invoice that cannot be issued is recorded and retried; nothing half-made is left", async () => {
    const o = await newOrg();
    // Unregistered customer without an address: invoices of ₹50,000 or more cannot be issued.
    const c = await customer(o, { address: false, email: false });
    const sub = await subscribe(o, {
      kind: "subscription",
      company_id: c.id,
      currency: "INR",
      interval_unit: "month",
      interval_count: 1,
      items: [line(o, "60000")],
    });
    const run = await svc.runDue();
    expect(run.errors).toBeGreaterThanOrEqual(1);
    let s = await getSub(o, sub.id);
    expect(s.invoices).toHaveLength(0);
    expect(s.last_error).toContain("Add the customer's billing address");
    expect(s.events.map((e: { event: string }) => e.event)).toContain("generation_failed");
    const drafts = await withTenant(
      env.db,
      o.orgId,
      async (tx) =>
        (await tx.query("SELECT count(*)::int AS n FROM invoices WHERE company_id = $1", [c.id])).rows[0].n,
    );
    expect(drafts).toBe(0);
    await svc.runDue(); // same error: one event, not one per run
    expect(
      (await getSub(o, sub.id)).events.filter((e: { event: string }) => e.event === "generation_failed"),
    ).toHaveLength(1);
    await o.client.post(`/companies/${c.id}/addresses`, {
      kind: "billing",
      line1: "3 Infantry Road",
      city: "Bengaluru",
      region_code: "29",
      postal_code: "560001",
      country: "IN",
      is_default: true,
    });
    await svc.runDue();
    s = await getSub(o, sub.id);
    expect(s.invoices).toHaveLength(1);
    expect(s.last_error).toBeNull();
  });

  it("SUB-012 validation: no past start, plan currency, contact of the customer, email needs issuing", async () => {
    const o = await newOrg();
    const c = await customer(o);
    const other = await customer(o);
    const base = {
      kind: "subscription",
      company_id: c.id,
      currency: "INR",
      interval_unit: "month",
      interval_count: 1,
      items: [line(o)],
    };
    const cases: [Record<string, unknown>, string][] = [
      [{ start_date: "2027-01-30" }, "start_date"],
      [{ contact_id: other.contactId }, "contact_id"],
      [{ auto_issue: false, auto_email: true }, "auto_email"],
      [{ items: undefined }, "items"],
      [{ max_occurrences: 3 }, "max_occurrences"],
    ];
    for (const [patch, field] of cases) {
      const res = await o.client.post("/subscriptions", { ...base, ...patch });
      expectStatus(res, 422);
      expect(body(res).error!.details.map((d) => d.field)).toContain(field);
    }
    // Starting later: nothing until then.
    const later = await subscribe(o, { ...base, start_date: "2027-02-10" });
    await svc.runDue();
    expect((await getSub(o, later.id)).invoices).toHaveLength(0);
    env.clock.advance(10 * DAY);
    await svc.runDue();
    expect((await getSub(o, later.id)).invoices).toHaveLength(1);
  });
});
