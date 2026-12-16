import { randomUUID } from "node:crypto";
import type pg from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { asTenant, freshDatabase, seedOrg } from "./helpers.js";

/** Schema-level guarantees of migration 0002 (CRM). The API tests cover behaviour on top of these. */
let urls: { owner: string; app: string };
let a: Awaited<ReturnType<typeof seedOrg>>;
let b: Awaited<ReturnType<typeof seedOrg>>;
const ids = {
  company: randomUUID(),
  pipeline: randomUUID(),
  open: randomUUID(),
  won: randomUUID(),
  lead: randomUUID(),
  deal: randomUUID(),
};
const otherPipeline = { pipeline: randomUUID(), open: randomUUID() };

const CRM_TABLES = [
  "record_sequences",
  "companies",
  "addresses",
  "contacts",
  "pipelines",
  "pipeline_stages",
  "leads",
  "deals",
  "deal_stage_history",
  "activities",
  "tags",
  "entity_tags",
];

async function seedCrm(c: pg.Client, orgId: string, memberId: string) {
  await c.query("INSERT INTO record_sequences (organization_id, entity) VALUES ($1, 'lead')", [orgId]);
  await c.query(
    "INSERT INTO companies (id, organization_id, name, owner_member_id, country) VALUES ($1, $2, 'Acme', $3, 'IN')",
    [ids.company, orgId, memberId],
  );
  await c.query(
    "INSERT INTO addresses (id, organization_id, company_id, kind, line1, city, region_code, country) VALUES ($1, $2, $3, 'billing', 'x', 'y', '29', 'IN')",
    [randomUUID(), orgId, ids.company],
  );
  await c.query(
    "INSERT INTO contacts (id, organization_id, company_id, first_name, owner_member_id) VALUES ($1, $2, $3, 'Asha', $4)",
    [randomUUID(), orgId, ids.company, memberId],
  );
  for (const p of [
    { id: ids.pipeline, open: ids.open, name: "Main" },
    { id: otherPipeline.pipeline, open: otherPipeline.open, name: "Other" },
  ]) {
    await c.query("INSERT INTO pipelines (id, organization_id, name) VALUES ($1, $2, $3)", [
      p.id,
      orgId,
      p.name,
    ]);
    await c.query(
      "INSERT INTO pipeline_stages (id, organization_id, pipeline_id, name, position, probability) VALUES ($1, $2, $3, 'Open', 1, 10)",
      [p.open, orgId, p.id],
    );
  }
  await c.query(
    "INSERT INTO pipeline_stages (id, organization_id, pipeline_id, name, position, probability, kind) VALUES ($1, $2, $3, 'Won', 2, 100, 'won')",
    [ids.won, orgId, ids.pipeline],
  );
  await c.query(
    "INSERT INTO leads (id, organization_id, number, first_name, owner_member_id) VALUES ($1, $2, 'LD-00001', 'Lead', $3)",
    [ids.lead, orgId, memberId],
  );
  await c.query(
    "INSERT INTO deals (id, organization_id, number, name, company_id, pipeline_id, stage_id, owner_member_id, currency) VALUES ($1, $2, 'DL-00001', 'Deal', $3, $4, $5, $6, 'INR')",
    [ids.deal, orgId, ids.company, ids.pipeline, ids.open, memberId],
  );
  await c.query(
    "INSERT INTO deal_stage_history (id, organization_id, deal_id, to_stage_id) VALUES ($1, $2, $3, $4)",
    [randomUUID(), orgId, ids.deal, ids.open],
  );
  await c.query(
    "INSERT INTO activities (id, organization_id, type, title, assigned_member_id, deal_id) VALUES ($1, $2, 'task', 'Call', $3, $4)",
    [randomUUID(), orgId, memberId, ids.deal],
  );
  const tag = randomUUID();
  await c.query("INSERT INTO tags (id, organization_id, name) VALUES ($1, $2, 'vip')", [tag, orgId]);
  await c.query(
    "INSERT INTO entity_tags (organization_id, tag_id, entity_type, entity_id) VALUES ($1, $2, 'company', $3)",
    [orgId, tag, ids.company],
  );
}

beforeAll(async () => {
  urls = await freshDatabase("veyra_sales_crmdbtest");
  a = await seedOrg(urls.app, "crm-alpha");
  b = await seedOrg(urls.app, "crm-beta");
  await asTenant(urls.app, a.orgId, (c) => seedCrm(c, a.orgId, a.memberId));
});

const expectFails = (orgId: string, sql: string, params: unknown[], pattern: RegExp) =>
  expect(asTenant(urls.app, orgId, (c) => c.query(sql, params))).rejects.toThrow(pattern);

describe("CRM schema (DB-CRM)", () => {
  it("DB-CRM-001 every CRM table is tenant-isolated by row-level security", async () => {
    await asTenant(urls.app, a.orgId, async (c) => {
      for (const t of CRM_TABLES)
        expect((await c.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n, t).toBeGreaterThan(0);
    });
    await asTenant(urls.app, b.orgId, async (c) => {
      for (const t of CRM_TABLES)
        expect((await c.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n, t).toBe(0);
      expect(
        (await c.query("UPDATE companies SET name = 'pwned' WHERE id = $1", [ids.company])).rowCount,
      ).toBe(0);
    });
    await expectFails(
      b.orgId,
      "INSERT INTO companies (id, organization_id, name, owner_member_id, country) VALUES ($1, $2, 'x', $3, 'IN')",
      [randomUUID(), a.orgId, a.memberId],
      /row-level security/,
    );
  });

  it("DB-CRM-002 composite keys stop cross-tenant links and a deal's stage must belong to its pipeline", async () => {
    // Org B referencing org A's company: the FK row is invisible, so the insert fails.
    await expectFails(
      b.orgId,
      "INSERT INTO contacts (id, organization_id, company_id, first_name, owner_member_id) VALUES ($1, $2, $3, 'x', $4)",
      [randomUUID(), b.orgId, ids.company, b.memberId],
      /foreign key/,
    );
    await expectFails(
      a.orgId,
      "UPDATE deals SET stage_id = $2 WHERE id = $1",
      [ids.deal, otherPipeline.open],
      /foreign key/,
    );
  });

  it("DB-CRM-003 enforces deal, lead, stage and activity invariants", async () => {
    await expectFails(
      a.orgId,
      "UPDATE deals SET status = 'won' WHERE id = $1",
      [ids.deal],
      /check constraint/,
    );
    await expectFails(
      a.orgId,
      "UPDATE deals SET status = 'lost', lost_at = now() WHERE id = $1",
      [ids.deal],
      /check constraint/,
    );
    await expectFails(a.orgId, "UPDATE deals SET value = -1 WHERE id = $1", [ids.deal], /check constraint/);
    await expectFails(
      a.orgId,
      "UPDATE leads SET status = 'converted' WHERE id = $1",
      [ids.lead],
      /check constraint/,
    );
    await expectFails(
      a.orgId,
      "INSERT INTO pipeline_stages (id, organization_id, pipeline_id, name, position, probability, kind) VALUES ($1, $2, $3, 'Won2', 3, 90, 'won')",
      [randomUUID(), a.orgId, ids.pipeline],
      /check constraint/,
    );
    await expectFails(
      a.orgId,
      "INSERT INTO activities (id, organization_id, type, title, assigned_member_id) VALUES ($1, $2, 'task', 'Orphan', $3)",
      [randomUUID(), a.orgId, a.memberId],
      /check constraint/,
    );
    await expectFails(
      a.orgId,
      "INSERT INTO companies (id, organization_id, name, owner_member_id, country, tax_status) VALUES ($1, $2, 'NoGst', $3, 'IN', 'registered')",
      [randomUUID(), a.orgId, a.memberId],
      /check constraint/,
    );
    await expectFails(
      a.orgId,
      "INSERT INTO addresses (id, organization_id, company_id, kind, line1, city, country) VALUES ($1, $2, $3, 'shipping', 'x', 'y', 'IN')",
      [randomUUID(), a.orgId, ids.company],
      /check constraint/,
    );
  });

  it("DB-CRM-004 contact emails are unique per organization, case-insensitively, among active contacts", async () => {
    await asTenant(urls.app, a.orgId, (c) =>
      c.query(
        "INSERT INTO contacts (id, organization_id, first_name, email, owner_member_id) VALUES ($1, $2, 'A', 'dup@x.in', $3)",
        [randomUUID(), a.orgId, a.memberId],
      ),
    );
    await expectFails(
      a.orgId,
      "INSERT INTO contacts (id, organization_id, first_name, email, owner_member_id) VALUES ($1, $2, 'B', 'dup@x.in', $3)",
      [randomUUID(), a.orgId, a.memberId],
      /contacts_email_uniq/,
    );
    // A differently cased copy cannot get in either: since 0011 stored emails must be lower case.
    await expectFails(
      a.orgId,
      "INSERT INTO contacts (id, organization_id, first_name, email, owner_member_id) VALUES ($1, $2, 'B', 'DUP@x.in', $3)",
      [randomUUID(), a.orgId, a.memberId],
      /contacts_email_lower/,
    );
    // The same email in another organization is fine.
    await asTenant(urls.app, b.orgId, (c) =>
      c.query(
        "INSERT INTO contacts (id, organization_id, first_name, email, owner_member_id) VALUES ($1, $2, 'B', 'dup@x.in', $3)",
        [randomUUID(), b.orgId, b.memberId],
      ),
    );
  });
});
