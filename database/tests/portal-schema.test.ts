import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { migrateDown, migrateUp } from "../scripts/migrator.js";
import { asTenant, freshDatabase, revertTo, seedOrg } from "./helpers.js";

/** Schema-level guarantees of migration 0008 (customer portal). The API tests cover behaviour. */
let urls: { owner: string; app: string };
let a: Awaited<ReturnType<typeof seedOrg>>;
let b: Awaited<ReturnType<typeof seedOrg>>;

const TABLES = ["portal_access", "portal_link_tokens", "portal_sessions"];
const hash = (s: string) => createHash("sha256").update(s).digest();

beforeAll(async () => {
  urls = await freshDatabase("veyra_sales_portaltest");
  a = await seedOrg(urls.app, "portal-a");
  b = await seedOrg(urls.app, "portal-b");
});

type Org = { orgId: string; memberId: string };

async function contact(c: pg.Client, org: Org, email: string) {
  const companyId = randomUUID();
  await c.query(
    "INSERT INTO companies (id, organization_id, name, owner_member_id, country) VALUES ($1, $2, $3, $4, 'IN')",
    [companyId, org.orgId, `Co ${companyId.slice(0, 6)}`, org.memberId],
  );
  const contactId = randomUUID();
  await c.query(
    "INSERT INTO contacts (id, organization_id, company_id, first_name, email, owner_member_id) VALUES ($1,$2,$3,'Asha',$4,$5)",
    [contactId, org.orgId, companyId, email, org.memberId],
  );
  return { companyId, contactId };
}

async function access(c: pg.Client, org: Org, who: { companyId: string; contactId: string }) {
  const id = randomUUID();
  await c.query(
    `INSERT INTO portal_access (id, organization_id, company_id, contact_id, invited_at, last_invited_at)
     VALUES ($1,$2,$3,$4,now(),now())`,
    [id, org.orgId, who.companyId, who.contactId],
  );
  return id;
}

async function link(c: pg.Client, org: Org, accessId: string, token: string) {
  const id = randomUUID();
  await c.query(
    `INSERT INTO portal_link_tokens (id, organization_id, access_id, token_hash, purpose, expires_at, created_at)
     VALUES ($1,$2,$3,$4,'sign_in', now() + interval '15 minutes', now())`,
    [id, org.orgId, accessId, hash(token)],
  );
  return id;
}

describe("portal schema (0008)", () => {
  it("DB-PRT-001 forces row level security on the portal tables; lookups without a tenant return only ids", async () => {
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
    const accessId = await asTenant(urls.app, a.orgId, async (c) => {
      const id = await access(c, a, await contact(c, a, "asha@customer.test"));
      await link(c, a, id, "token-a");
      return id;
    });
    for (const t of TABLES)
      expect(
        await asTenant(urls.app, b.orgId, async (c) => (await c.query(`SELECT 1 FROM ${t}`)).rowCount),
      ).toBe(0);
    expect(
      await asTenant(urls.app, null, async (c) => (await c.query("SELECT 1 FROM portal_access")).rowCount),
    ).toBe(0);
    // Another tenant cannot attach a link to org A's access.
    await expect(asTenant(urls.app, b.orgId, (c) => link(c, b, accessId, "token-b"))).rejects.toThrow(
      /foreign key/,
    );
    // Without a tenant, only the lookup functions answer, with the organization and access id.
    const found = await asTenant(urls.app, null, async (c) => ({
      byEmail: (await c.query("SELECT * FROM app_portal_access_for_email($1)", ["ASHA@customer.test"])).rows,
      byLink: (await c.query("SELECT * FROM app_find_portal_link($1)", [hash("token-a")])).rows,
      missing: (await c.query("SELECT * FROM app_find_portal_link($1)", [hash("nope")])).rowCount,
    }));
    expect(found.byEmail).toEqual([{ organization_id: a.orgId, access_id: accessId }]);
    expect(found.byLink).toEqual([{ organization_id: a.orgId, access_id: accessId }]);
    expect(found.missing).toBe(0);
  });

  it("DB-PRT-002 a link is used once; revoked access stays revoked and never moves; one active access per contact", async () => {
    await asTenant(urls.app, a.orgId, async (c) => {
      const who = await contact(c, a, "ravi@customer.test");
      const accessId = await access(c, a, who);
      const linkId = await link(c, a, accessId, "token-once");
      await c.query("UPDATE portal_link_tokens SET used_at = now() WHERE id = $1", [linkId]);
      await c.query("SAVEPOINT s");
      await expect(
        c.query("UPDATE portal_link_tokens SET used_at = NULL WHERE id = $1", [linkId]),
      ).rejects.toThrow(/used once/);
      await c.query("ROLLBACK TO SAVEPOINT s");
      await expect(
        c.query("UPDATE portal_link_tokens SET expires_at = now() + interval '1 day' WHERE id = $1", [
          linkId,
        ]),
      ).rejects.toThrow(/permission denied/);
      await c.query("ROLLBACK TO SAVEPOINT s");

      await c.query("SAVEPOINT s");
      await expect(access(c, a, who)).rejects.toThrow(/portal_access_one_active/);
      await c.query("ROLLBACK TO SAVEPOINT s");

      await c.query("UPDATE portal_access SET status = 'revoked', revoked_at = now() WHERE id = $1", [
        accessId,
      ]);
      await c.query("SAVEPOINT s");
      await expect(
        c.query("UPDATE portal_access SET status = 'active', revoked_at = NULL WHERE id = $1", [accessId]),
      ).rejects.toThrow(/cannot be changed/);
      await c.query("ROLLBACK TO SAVEPOINT s");
      // Inviting again after a revoke creates a new access.
      await access(c, a, who);
      // A revoked access is not found by email.
      const other = await contact(c, a, "meera@customer.test");
      const otherAccess = await access(c, a, other);
      await c.query("UPDATE portal_access SET status = 'revoked', revoked_at = now() WHERE id = $1", [
        otherAccess,
      ]);
    });
    const byEmail = await asTenant(
      urls.app,
      null,
      async (c) =>
        (await c.query("SELECT * FROM app_portal_access_for_email('meera@customer.test')")).rowCount,
    );
    expect(byEmail).toBe(0);
  });

  it("DB-PRT-003 quotations accept the portal as a decision channel; the reverse migration maps it back", async () => {
    const c = new pg.Client({ connectionString: urls.owner });
    await c.connect();
    try {
      const { rows } = await c.query<{ def: string }>(
        "SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'quotations_decision_channel_check'",
      );
      expect(rows[0]!.def).toContain("portal");
    } finally {
      await c.end();
    }
    await revertTo(urls.owner, "0008_portal");
    expect(await migrateDown({ ownerUrl: urls.owner, log: () => {} })).toBe("0008_portal");
    await migrateUp({ ownerUrl: urls.owner, appPassword: "test-app-password", log: () => {} });
  });
});
