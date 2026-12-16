import { randomUUID } from "node:crypto";
import pg from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { asTenant, freshDatabase, seedOrg } from "./helpers.js";

/** Schema-level guarantees of migration 0009 (notifications and automation). The API tests cover behaviour. */
let urls: { owner: string; app: string };
let a: Awaited<ReturnType<typeof seedOrg>>;
let b: Awaited<ReturnType<typeof seedOrg>>;

const TABLES = ["notifications", "automation_rules", "outbox_consumptions"];

beforeAll(async () => {
  urls = await freshDatabase("veyra_sales_automationtest");
  a = await seedOrg(urls.app, "auto-a");
  b = await seedOrg(urls.app, "auto-b");
});

const notify = (c: pg.Client, org: { orgId: string; memberId: string }, key: string, id = randomUUID()) =>
  c.query(
    `INSERT INTO notifications (id, organization_id, recipient_member_id, rule_key, title, dedupe_key, created_at)
     VALUES ($1, $2, $3, 'invoice_overdue', 'Invoice overdue', $4, now())`,
    [id, org.orgId, org.memberId, key],
  );

describe("automation schema (DB-AUT)", () => {
  it("DB-AUT-001 forces row-level security on every new table and hides other organizations' rows", async () => {
    const owner = new pg.Client({ connectionString: urls.owner });
    await owner.connect();
    const { rows } = await owner.query(
      "SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = ANY($1) ORDER BY relname",
      [TABLES],
    );
    await owner.end();
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.relrowsecurity && r.relforcerowsecurity)).toBe(true);

    await asTenant(urls.app, a.orgId, (c) => notify(c, a, "k1"));
    await asTenant(urls.app, a.orgId, (c) =>
      c.query(
        "INSERT INTO automation_rules (organization_id, rule_key, enabled, updated_at) VALUES ($1, 'stale_deal', false, now())",
        [a.orgId],
      ),
    );
    for (const t of ["notifications", "automation_rules"]) {
      const seen = await asTenant(urls.app, b.orgId, (c) => c.query(`SELECT count(*)::int AS n FROM ${t}`));
      expect(seen.rows[0].n).toBe(0);
    }
    // Writing into another organization is refused.
    await expect(asTenant(urls.app, b.orgId, (c) => notify(c, a, "k2"))).rejects.toThrow(
      /row-level security/,
    );
  });

  it("DB-AUT-002 one notification per recipient and situation; read once; nothing else changes", async () => {
    await asTenant(urls.app, a.orgId, (c) => notify(c, a, "invoice:1:2026-12-01"));
    await expect(asTenant(urls.app, a.orgId, (c) => notify(c, a, "invoice:1:2026-12-01"))).rejects.toThrow(
      /duplicate key/,
    );
    const id = randomUUID();
    await asTenant(urls.app, a.orgId, (c) => notify(c, a, "k-read", id));
    await asTenant(urls.app, a.orgId, (c) =>
      c.query("UPDATE notifications SET read_at = now() WHERE id = $1", [id]),
    );
    await expect(
      asTenant(urls.app, a.orgId, (c) =>
        c.query("UPDATE notifications SET read_at = now() WHERE id = $1", [id]),
      ),
    ).rejects.toThrow(/cannot be changed/);
    // The app role may only set read_at.
    await expect(
      asTenant(urls.app, a.orgId, (c) => c.query("UPDATE notifications SET title = 'x' WHERE id = $1", [id])),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asTenant(urls.app, a.orgId, (c) => c.query("DELETE FROM notifications WHERE id = $1", [id])),
    ).rejects.toThrow(/permission denied/);
  });

  it("DB-AUT-003 an outbox event is consumed once per consumer, and the job's organization list needs no tenant", async () => {
    const eventId = randomUUID();
    await asTenant(urls.app, a.orgId, (c) =>
      c.query(
        `INSERT INTO outbox_events (id, organization_id, event_type, subject_type, subject_id, payload)
         VALUES ($1, $2, 'deal.won', 'deal', $3, '{}')`,
        [eventId, a.orgId, randomUUID()],
      ),
    );
    const consume = (c: pg.Client) =>
      c.query(
        "INSERT INTO outbox_consumptions (organization_id, consumer, event_id, processed_at) VALUES ($1, 'notifications', $2, now())",
        [a.orgId, eventId],
      );
    await asTenant(urls.app, a.orgId, consume);
    await expect(asTenant(urls.app, a.orgId, consume)).rejects.toThrow(/duplicate key/);
    const orgs = await asTenant(urls.app, null, (c) =>
      c.query("SELECT organization_id FROM app_orgs_for_automation()"),
    );
    expect(orgs.rows.map((r) => r.organization_id)).toEqual(expect.arrayContaining([a.orgId, b.orgId]));
  });
});
