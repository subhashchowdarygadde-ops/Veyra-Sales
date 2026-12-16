import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { asTenant, freshDatabase, seedOrg } from "./helpers.js";

/**
 * Index use under forced row-level security (0011_performance, docs/performance/PERFORMANCE_REPORT.md).
 * Sequential scans are switched off so the planner uses an index whenever it may. The lookup value
 * must be in the index condition: with citext's non-leakproof "=", the RLS barrier keeps it out, and
 * the index then only narrows to the organization while every one of its rows is filtered.
 */
let app: string;
let orgId: string;
let memberId: string;

beforeAll(async () => {
  const urls = await freshDatabase("veyra_sales_perftest");
  app = urls.app;
  ({ orgId, memberId } = await seedOrg(app, "perf-schema"));
});

async function plan(sql: string, params: unknown[]) {
  return asTenant(app, orgId, async (c) => {
    await c.query("SET LOCAL enable_seqscan = off");
    const { rows } = await c.query(`EXPLAIN (FORMAT JSON) ${sql}`, params);
    // The scan node is the plan itself or, under a LIMIT, its only child.
    let node = rows[0]["QUERY PLAN"][0].Plan;
    while (node.Plans?.length === 1 && !node["Index Name"]) node = node.Plans[0];
    return { index: node["Index Name"] as string | undefined, cond: String(node["Index Cond"] ?? "") };
  });
}

describe("duplicate lookups under row-level security (DB-PERF)", () => {
  it("DB-PERF-001 lead email, lead phone and contact email lookups are index scans as the app role", async () => {
    const leadEmail = await plan(
      `SELECT id FROM leads WHERE email::text = $1 AND archived_at IS NULL
          AND status NOT IN ('converted', 'lost') AND ($2::uuid IS NULL OR id <> $2) LIMIT 3`,
      ["a@example.test", null],
    );
    expect(leadEmail.index).toBe("leads_email_text_idx");
    expect(leadEmail.cond).toContain("a@example.test");
    const leadPhone = await plan(
      `SELECT id FROM leads WHERE phone = $1 AND archived_at IS NULL
          AND status NOT IN ('converted', 'lost') AND ($2::uuid IS NULL OR id <> $2) LIMIT 3`,
      ["+919876543210", null],
    );
    expect(leadPhone.index).toBe("leads_phone_idx");
    expect(leadPhone.cond).toContain("+919876543210");
    const contactEmail = await plan(
      "SELECT id FROM contacts WHERE email::text = $1 AND archived_at IS NULL AND ($2::uuid IS NULL OR id <> $2)",
      ["a@example.test", null],
    );
    expect(contactEmail.index).toBe("contacts_email_text_idx");
    expect(contactEmail.cond).toContain("a@example.test");
    // The reason for the change: the citext comparison cannot use an index under RLS.
    const citext = await plan("SELECT id FROM contacts WHERE email = $1 AND archived_at IS NULL", [
      "a@example.test",
    ]);
    expect(citext.cond).not.toContain("a@example.test");
  });

  it("DB-PERF-002 stored lead and contact emails must be lower case, so text lookups miss nothing", async () => {
    await expect(
      asTenant(app, orgId, (c) =>
        c.query(
          "INSERT INTO leads (id, organization_id, number, first_name, owner_member_id, email) VALUES ($1, $2, 'LD-90001', 'Up', $3, 'Asha@Example.test')",
          [randomUUID(), orgId, memberId],
        ),
      ),
    ).rejects.toThrow(/leads_email_lower/);
    await expect(
      asTenant(app, orgId, (c) =>
        c.query(
          "INSERT INTO contacts (id, organization_id, first_name, owner_member_id, email) VALUES ($1, $2, 'Up', $3, 'Asha@Example.test')",
          [randomUUID(), orgId, memberId],
        ),
      ),
    ).rejects.toThrow(/contacts_email_lower/);
    await asTenant(app, orgId, (c) =>
      c.query(
        "INSERT INTO leads (id, organization_id, number, first_name, owner_member_id, email) VALUES ($1, $2, 'LD-90002', 'Low', $3, 'asha@example.test')",
        [randomUUID(), orgId, memberId],
      ),
    );
  });

  it("DB-PERF-003 list pages read newest first from an index, not by sorting every row", async () => {
    for (const table of ["leads", "contacts", "companies", "deals", "activities", "invoices", "payments"]) {
      const page = await plan(
        `SELECT id FROM ${table} t WHERE ($1::timestamptz IS NULL OR (t.created_at, t.id) < ($1::timestamptz, $2::uuid))
          ORDER BY t.created_at DESC, t.id DESC LIMIT 51`,
        [null, null],
      );
      expect(page.index, table).toBe(`${table}_list_idx`);
    }
  });
});
