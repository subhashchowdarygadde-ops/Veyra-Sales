import { randomUUID } from "node:crypto";
import pg from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { migrateDown, migrateUp } from "../scripts/migrator.js";
import { asTenant, freshDatabase, seedOrg } from "./helpers.js";

/** Schema-level guarantees of migration 0004 (billing). The API tests cover behaviour. */
let urls: { owner: string; app: string };
let a: Awaited<ReturnType<typeof seedOrg>>;
let b: Awaited<ReturnType<typeof seedOrg>>;

const BILLING_TABLES = [
  "billing_settings",
  "invoices",
  "invoice_share_links",
  "credit_notes",
  "payments",
  "payment_allocations",
  "credit_applications",
  "refunds",
  "invoice_reminders",
];

beforeAll(async () => {
  urls = await freshDatabase("veyra_sales_billingtest");
  await migrateDown({ ownerUrl: urls.owner, log: () => {} }); // 0005
  await migrateDown({ ownerUrl: urls.owner, log: () => {} }); // 0004
  a = await seedOrg(urls.app, "billing-a"); // exists before 0004
  await migrateUp({ ownerUrl: urls.owner, appPassword: "test-app-password", log: () => {} });
  b = await seedOrg(urls.app, "billing-b");
});

async function company(c: pg.Client, org: { orgId: string; memberId: string }) {
  const id = randomUUID();
  await c.query(
    "INSERT INTO companies (id, organization_id, name, owner_member_id, country) VALUES ($1, $2, $3, $4, 'IN')",
    [id, org.orgId, `Co ${id.slice(0, 6)}`, org.memberId],
  );
  return id;
}

/** An issued invoice for 1,180.00 inserted directly (bypassing the API on purpose). */
async function issuedInvoice(
  c: pg.Client,
  org: { orgId: string; memberId: string },
  companyId: string,
  number: string,
) {
  const id = randomUUID();
  await c.query(
    `INSERT INTO invoices (id, organization_id, number, financial_year, status, company_id, owner_member_id, issue_date,
       due_date, payment_terms_days, supplier, customer, subtotal, discount_total, taxable_total, tax_totals, tax_total,
       round_off, grand_total, balance_due, issued_at, currency, tax_regime, tax_treatment)
     VALUES ($1,$2,$3,'2026-27','issued',$4,$5,'2026-12-01','2026-12-31',30,'{}','{}',1000,0,1000,'[]',180,0,1180,1180,now(),
             'INR','in_gst','regular')`,
    [id, org.orgId, number, companyId, org.memberId],
  );
  return id;
}

describe("billing schema (0004)", () => {
  it("DB-BIL-001 forces row level security on every billing table and seeds settings for existing organizations", async () => {
    const c = new pg.Client({ connectionString: urls.owner });
    await c.connect();
    try {
      const { rows } = await c.query<{
        relname: string;
        relrowsecurity: boolean;
        relforcerowsecurity: boolean;
      }>("SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = ANY($1)", [
        BILLING_TABLES,
      ]);
      expect(rows).toHaveLength(BILLING_TABLES.length);
      for (const r of rows)
        expect([r.relname, r.relrowsecurity, r.relforcerowsecurity]).toEqual([r.relname, true, true]);
    } finally {
      await c.end();
    }
    const settings = await asTenant(
      urls.app,
      a.orgId,
      async (c) =>
        (await c.query("SELECT invoice_prefix, payment_terms_days, reminder_offsets FROM billing_settings"))
          .rows,
    );
    expect(settings).toEqual([
      { invoice_prefix: "INV", payment_terms_days: 30, reminder_offsets: [-3, 1, 7, 15, 30] },
    ]);
  });

  it("DB-BIL-002 keeps invoice amounts consistent: balance formula, numbers only when issued, unique numbers", async () => {
    await asTenant(urls.app, a.orgId, async (c) => {
      const co = await company(c, a);
      await issuedInvoice(c, a, co, "INV/26-27/00001");
      await c.query("SAVEPOINT s");
      await expect(issuedInvoice(c, a, co, "INV/26-27/00001")).rejects.toThrow(/invoices_number_uniq/);
      await c.query("ROLLBACK TO SAVEPOINT s");
      // A balance that does not match total − paid − credits is refused.
      await expect(
        c.query(`UPDATE invoices SET amount_paid = 100 WHERE number = 'INV/26-27/00001'`),
      ).rejects.toThrow(/check constraint/);
      await c.query("ROLLBACK TO SAVEPOINT s");
      // A draft cannot carry a number.
      await expect(
        c.query(
          `INSERT INTO invoices (id, organization_id, number, financial_year, status, company_id, owner_member_id, issue_date,
             due_date, payment_terms_days, supplier, customer, subtotal, discount_total, taxable_total, tax_totals, tax_total,
             round_off, grand_total, balance_due, currency, tax_regime, tax_treatment)
           VALUES ($1,$2,'X/1','2026-27','draft',$3,$4,'2026-12-01','2026-12-31',30,'{}','{}',1,0,1,'[]',0,0,1,1,'INR','in_gst','regular')`,
          [randomUUID(), a.orgId, co, a.memberId],
        ),
      ).rejects.toThrow(/check constraint/);
      await c.query("ROLLBACK TO SAVEPOINT s");
    });
  });

  it("DB-BIL-003 issued invoices cannot be edited, reopened or deleted, even by direct SQL", async () => {
    const id = await asTenant(urls.app, a.orgId, async (c) =>
      issuedInvoice(c, a, await company(c, a), "INV/26-27/00002"),
    );
    for (const sql of [
      "UPDATE invoices SET grand_total = 1, balance_due = 1 WHERE id = $1",
      'UPDATE invoices SET customer = \'{"name":"x"}\' WHERE id = $1',
      "UPDATE invoices SET status = 'draft', number = NULL, financial_year = NULL, issued_at = NULL WHERE id = $1",
      "DELETE FROM invoices WHERE id = $1",
    ])
      await expect(asTenant(urls.app, a.orgId, (c) => c.query(sql, [id]))).rejects.toThrow();
    // Settlement columns may change (the service keeps them in step with the ledger).
    await asTenant(urls.app, a.orgId, (c) =>
      c.query(
        "UPDATE invoices SET amount_paid = 180, balance_due = 1000, status = 'partially_paid' WHERE id = $1",
        [id],
      ),
    );
  });

  it("DB-BIL-004 ledger rows are append-only and cannot point at another tenant's invoice", async () => {
    const { invoiceId, paymentId } = await asTenant(urls.app, a.orgId, async (c) => {
      const co = await company(c, a);
      const invoiceId = await issuedInvoice(c, a, co, "INV/26-27/00003");
      const paymentId = randomUUID();
      await c.query(
        `INSERT INTO payments (id, organization_id, number, company_id, payment_date, amount, method, unallocated, currency)
         VALUES ($1,$2,'RCT/26-27/00001',$3,'2026-12-10',100,'upi',100,'INR')`,
        [paymentId, a.orgId, co],
      );
      await c.query(
        `INSERT INTO payment_allocations (id, organization_id, payment_id, invoice_id, amount, allocated_on)
         VALUES ($1,$2,$3,$4,100,'2026-12-10')`,
        [randomUUID(), a.orgId, paymentId, invoiceId],
      );
      return { invoiceId, paymentId };
    });
    await expect(
      asTenant(urls.app, a.orgId, (c) =>
        c.query("DELETE FROM payment_allocations WHERE payment_id = $1", [paymentId]),
      ),
    ).rejects.toThrow(/permission denied|cannot be deleted/);
    await expect(
      asTenant(urls.app, a.orgId, (c) =>
        c.query("UPDATE payment_allocations SET amount = 1 WHERE payment_id = $1", [paymentId]),
      ),
    ).rejects.toThrow(/only be reversed/);
    await expect(
      asTenant(urls.app, a.orgId, (c) =>
        c.query("UPDATE payments SET amount = 1 WHERE id = $1", [paymentId]),
      ),
    ).rejects.toThrow(/reverse it instead/);
    // Organization B cannot see A's ledger, nor allocate its own payment to A's invoice.
    const seen = await asTenant(
      urls.app,
      b.orgId,
      async (c) => (await c.query("SELECT id FROM payment_allocations")).rowCount,
    );
    expect(seen).toBe(0);
    await expect(
      asTenant(urls.app, b.orgId, async (c) => {
        const co = await company(c, b);
        const pid = randomUUID();
        await c.query(
          `INSERT INTO payments (id, organization_id, number, company_id, payment_date, amount, method, unallocated, currency)
           VALUES ($1,$2,'RCT/26-27/00001',$3,'2026-12-10',100,'upi',100,'INR')`,
          [pid, b.orgId, co],
        );
        await c.query(
          `INSERT INTO payment_allocations (id, organization_id, payment_id, invoice_id, amount, allocated_on)
           VALUES ($1,$2,$3,$4,100,'2026-12-10')`,
          [randomUUID(), b.orgId, pid, invoiceId],
        );
      }),
    ).rejects.toThrow(/foreign key/);
  });

  it("DB-BIL-005 the share-link lookup ignores revoked links and exposes nothing else without a tenant", async () => {
    const hash = Buffer.from("a".repeat(32));
    await asTenant(urls.app, a.orgId, async (c) => {
      const inv = await issuedInvoice(c, a, await company(c, a), "INV/26-27/00004");
      await c.query(
        `INSERT INTO invoice_share_links (id, organization_id, invoice_id, token_hash, expires_at, revoked_at)
         VALUES ($1,$2,$3,$4, now() + interval '1 day', now())`,
        [randomUUID(), a.orgId, inv, hash],
      );
    });
    const r = await asTenant(urls.app, null, async (c) => ({
      direct: (await c.query("SELECT id FROM invoices")).rowCount,
      links: (await c.query("SELECT id FROM invoice_share_links")).rowCount,
      revoked: (await c.query("SELECT * FROM app_find_invoice_share($1)", [hash])).rowCount,
    }));
    expect(r).toEqual({ direct: 0, links: 0, revoked: 0 });
  });
});
