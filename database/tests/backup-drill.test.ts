import pg from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { runDrill, snapshot } from "../scripts/backup-drill.js";
import { asTenant, freshDatabase, seedOrg, testUrls } from "./helpers.js";

/**
 * DB-BKP: the backup and restore drill (docs/operations/BACKUP_AND_RESTORE.md) on a real database.
 * The same drill runs by hand on a full-size dataset; this test proves it restores everything and
 * that it notices a difference.
 */
let urls: { owner: string; app: string };

beforeAll(async () => {
  urls = await freshDatabase("veyra_sales_backuptest");
  const a = await seedOrg(urls.app, "bkp-a");
  await seedOrg(urls.app, "bkp-b");
  // Some business rows with money, text with quotes and line breaks, and NULLs.
  await asTenant(urls.app, a.orgId, (c) =>
    c.query(
      `INSERT INTO companies (id, organization_id, name, country, owner_member_id, description, credit_limit)
       VALUES (gen_random_uuid(), $1, 'O''Brien & Sons', 'IN', $2, E'line one\\nline two', 250000.50),
              (gen_random_uuid(), $1, 'Kaveri Traders', 'IN', $2, NULL, NULL)`,
      [a.orgId, a.memberId],
    ),
  );
}, 120_000);

describe("backup and restore (DB-BKP)", () => {
  it("DB-BKP-001 a backup restores to an identical, still-isolated database", async () => {
    const report = await runDrill({
      sourceUrl: urls.owner,
      targetDb: "veyra_sales_backuptest_restored",
      appPassword: "test-app-password",
      log: () => {},
    });
    expect(report.mismatches).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.tables).toBeGreaterThan(50);
    expect(report.rows).toBeGreaterThan(10);
    expect(report.migrations.at(-1)).toBe("0012_access_control");
    expect(report.rlsForced).toBeGreaterThan(50);
    expect(report.auditAppendOnly).toBe(true);
    expect(report.tenantIsolation).toBe("checked");
  }, 120_000);

  it("DB-BKP-002 the drill's comparison notices a changed or missing row", async () => {
    const restored = testUrls("veyra_sales_backuptest_restored").owner;
    const before = await snapshot(urls.owner);
    const c = new pg.Client({ connectionString: restored });
    await c.connect();
    try {
      await c.query("SET row_security = off");
      await c.query("UPDATE companies SET name = 'Kaveri Traders Ltd' WHERE name = 'Kaveri Traders'");
      await c.query("DELETE FROM member_roles WHERE ctid = (SELECT ctid FROM member_roles LIMIT 1)");
    } finally {
      await c.end();
    }
    const after = await snapshot(restored);
    const diff = before
      .map((b) => ({ b, a: after.find((x) => x.table === b.table)! }))
      .filter(({ a, b }) => a.rows !== b.rows || a.checksum !== b.checksum)
      .map(({ b }) => b.table);
    expect(diff).toEqual(["companies", "member_roles"]);
  });
});
