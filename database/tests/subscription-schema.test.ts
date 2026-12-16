import { randomUUID } from "node:crypto";
import pg from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { migrateDown, migrateUp } from "../scripts/migrator.js";
import { asTenant, freshDatabase, revertTo, seedOrg } from "./helpers.js";

/** Schema-level guarantees of migration 0007 (recurring billing). The API tests cover behaviour. */
let urls: { owner: string; app: string };
let a: Awaited<ReturnType<typeof seedOrg>>;
let b: Awaited<ReturnType<typeof seedOrg>>;

const TABLES = [
  "subscription_plans",
  "subscriptions",
  "subscription_invoices",
  "subscription_dunning",
  "subscription_events",
];

beforeAll(async () => {
  urls = await freshDatabase("veyra_sales_subtest");
  a = await seedOrg(urls.app, "sub-a");
  b = await seedOrg(urls.app, "sub-b");
});

const ITEMS = JSON.stringify([
  { name: "Support", quantity: "1", unit_price: "1000", tax_category_id: randomUUID() },
]);

async function company(c: pg.Client, org: { orgId: string; memberId: string }) {
  const id = randomUUID();
  await c.query(
    "INSERT INTO companies (id, organization_id, name, owner_member_id, country) VALUES ($1, $2, $3, $4, 'IN')",
    [id, org.orgId, `Co ${id.slice(0, 6)}`, org.memberId],
  );
  return id;
}

async function subscription(
  c: pg.Client,
  org: { orgId: string; memberId: string },
  companyId: string,
  extra: Record<string, unknown> = {},
) {
  const id = randomUUID();
  const cols = {
    id,
    organization_id: org.orgId,
    kind: "subscription",
    status: "active",
    name: "Support plan",
    company_id: companyId,
    owner_member_id: org.memberId,
    currency: "INR",
    items: ITEMS,
    interval_unit: "month",
    interval_count: 1,
    start_date: "2027-01-01",
    billing_anchor: "2027-01-01",
    next_billing_date: "2027-01-01",
    ...extra,
  };
  const keys = Object.keys(cols);
  await c.query(
    `INSERT INTO subscriptions (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")})`,
    Object.values(cols),
  );
  return id;
}

async function invoice(c: pg.Client, org: { orgId: string; memberId: string }, companyId: string) {
  const id = randomUUID();
  await c.query(
    `INSERT INTO invoices (id, organization_id, status, company_id, owner_member_id, issue_date, due_date, payment_terms_days,
       supplier, customer, subtotal, discount_total, taxable_total, tax_totals, tax_total, round_off, grand_total,
       balance_due, currency, tax_regime, tax_treatment)
     VALUES ($1,$2,'draft',$3,$4,'2027-01-01','2027-01-31',30,'{}','{}',1000,0,1000,'[]',180,0,1180,1180,'INR','in_gst','regular')`,
    [id, org.orgId, companyId, org.memberId],
  );
  return id;
}

describe("subscription schema (0007)", () => {
  it("DB-SUB-001 forces row level security on every recurring billing table and isolates tenants", async () => {
    const c = new pg.Client({ connectionString: urls.owner });
    await c.connect();
    try {
      const { rows } = await c.query<{
        relname: string;
        relrowsecurity: boolean;
        relforcerowsecurity: boolean;
      }>("SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = ANY($1)", [
        TABLES,
      ]);
      expect(rows).toHaveLength(TABLES.length);
      for (const r of rows)
        expect([r.relname, r.relrowsecurity, r.relforcerowsecurity]).toEqual([r.relname, true, true]);
    } finally {
      await c.end();
    }
    const subId = await asTenant(urls.app, a.orgId, async (c) => subscription(c, a, await company(c, a)));
    expect(
      await asTenant(
        urls.app,
        b.orgId,
        async (c) => (await c.query("SELECT id FROM subscriptions")).rowCount,
      ),
    ).toBe(0);
    expect(
      await asTenant(urls.app, null, async (c) => (await c.query("SELECT id FROM subscriptions")).rowCount),
    ).toBe(0);
    // Another tenant cannot write a row for org A, nor link to org A's subscription.
    await expect(
      asTenant(urls.app, b.orgId, (c) =>
        c.query(
          "INSERT INTO subscription_events (id, organization_id, subscription_id, event, actor_type) VALUES ($1,$2,$3,'updated','system')",
          [randomUUID(), b.orgId, subId],
        ),
      ),
    ).rejects.toThrow(/foreign key/);
    // The job's lookup sees organizations with live subscriptions without a tenant.
    const orgs = await asTenant(
      urls.app,
      null,
      async (c) =>
        (
          await c.query<{ organization_id: string }>(
            "SELECT organization_id FROM app_orgs_with_subscription_work()",
          )
        ).rows,
    );
    expect(orgs.map((o) => o.organization_id)).toContain(a.orgId);
  });

  it("DB-SUB-002 a billing period is invoiced once; events are append-only; an ended subscription stays ended", async () => {
    await asTenant(urls.app, a.orgId, async (c) => {
      const co = await company(c, a);
      const sub = await subscription(c, a, co);
      const link = (invoiceId: string, kind = "period") =>
        c.query(
          `INSERT INTO subscription_invoices (id, organization_id, subscription_id, invoice_id, kind, period_start, period_end)
           VALUES ($1,$2,$3,$4,$5,'2027-01-01','2027-02-01')`,
          [randomUUID(), a.orgId, sub, invoiceId, kind],
        );
      await link(await invoice(c, a, co));
      await c.query("SAVEPOINT s");
      await expect(link(await invoice(c, a, co))).rejects.toThrow(/subscription_invoices_period_uniq/);
      await c.query("ROLLBACK TO SAVEPOINT s");
      // A proration invoice for the same period is allowed.
      await link(await invoice(c, a, co), "proration");

      const ev = randomUUID();
      await c.query(
        "INSERT INTO subscription_events (id, organization_id, subscription_id, event, actor_type) VALUES ($1,$2,$3,'created','system')",
        [ev, a.orgId, sub],
      );
      await c.query("SAVEPOINT s");
      await expect(c.query("UPDATE subscription_events SET note = 'x' WHERE id = $1", [ev])).rejects.toThrow(
        /permission denied|append-only/,
      );
      await c.query("ROLLBACK TO SAVEPOINT s");

      await c.query(
        "UPDATE subscriptions SET status = 'cancelled', ended_at = now(), next_billing_date = NULL WHERE id = $1",
        [sub],
      );
      await c.query("SAVEPOINT s");
      await expect(
        c.query(
          "UPDATE subscriptions SET status = 'active', ended_at = NULL, next_billing_date = '2027-03-01' WHERE id = $1",
          [sub],
        ),
      ).rejects.toThrow(/is cancelled/);
      await c.query("ROLLBACK TO SAVEPOINT s");
      // Kind and currency are fixed.
      const other = await subscription(c, a, co);
      await c.query("SAVEPOINT s");
      await expect(
        c.query("UPDATE subscriptions SET currency = 'USD' WHERE id = $1", [other]),
      ).rejects.toThrow(/cannot change/);
      await c.query("ROLLBACK TO SAVEPOINT s");
    });
  });

  it("DB-SUB-003 a schedule cannot carry contract features; states need their fields", async () => {
    await asTenant(urls.app, a.orgId, async (c) => {
      const co = await company(c, a);
      const bad: Record<string, unknown>[] = [
        { kind: "schedule", trial_end: "2027-01-15" },
        { kind: "schedule", status: "past_due", past_due_since: "2027-01-01" },
        { kind: "subscription", status: "completed", ended_at: new Date() },
        { status: "paused" }, // paused_at missing
        { status: "past_due" }, // past_due_since missing
        { auto_issue: false, auto_email: true },
        { next_billing_date: null },
      ];
      for (const extra of bad) {
        await c.query("SAVEPOINT s");
        await expect(subscription(c, a, co, extra)).rejects.toThrow(/check constraint/);
        await c.query("ROLLBACK TO SAVEPOINT s");
      }
      await subscription(c, a, co, { kind: "schedule", max_occurrences: 4, end_date: "2027-12-31" });
    });
  });

  it("DB-SUB-004 the reverse migration refuses once subscription invoices exist", async () => {
    await revertTo(urls.owner, "0007_subscriptions");
    await expect(migrateDown({ ownerUrl: urls.owner, log: () => {} })).rejects.toThrow(
      /cannot be reverted: subscription invoices exist/,
    );
    await migrateUp({ ownerUrl: urls.owner, appPassword: "test-app-password", log: () => {} });
  });
});
