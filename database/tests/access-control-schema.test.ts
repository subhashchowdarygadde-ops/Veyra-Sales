import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { migrateUp } from "../scripts/migrator.js";
import { asTenant, freshDatabase, revertTo, seedOrg } from "./helpers.js";

/**
 * 0012_access_control: roles become organization-managed, new permissions are backfilled so nobody
 * loses access, invitations gain their lifecycle columns (docs/security/ACCESS_CONTROL.md).
 */
let urls: { owner: string; app: string };
let a: Awaited<ReturnType<typeof seedOrg>>;
const rep = randomUUID();
const viewer = randomUUID();
const mgr = randomUUID();

beforeAll(async () => {
  urls = await freshDatabase("veyra_sales_accesstest");
  await revertTo(urls.owner, "0011_performance");
  a = await seedOrg(urls.app, "access-a");
  // Roles as 0001 left them: seeded templates were locked (is_system).
  await asTenant(urls.app, a.orgId, async (c) => {
    for (const [id, key, name] of [
      [rep, "sales_rep", "Sales Representative"],
      [viewer, "viewer", "Viewer"],
      [mgr, "regional", "Regional"],
    ] as const)
      await c.query(
        "INSERT INTO roles (id, organization_id, key, name, is_system) VALUES ($1, $2, $3, $4, $5)",
        [id, a.orgId, key, name, key !== "regional"],
      );
    const grant = (role: string, key: string, scope: string | null) =>
      c.query(
        "INSERT INTO role_permissions (organization_id, role_id, permission_key, scope) VALUES ($1, $2, $3, $4)",
        [a.orgId, role, key, scope],
      );
    await grant(a.roleId, "lead:write", "all");
    await grant(rep, "lead:write", "own");
    await grant(rep, "deal:write", "own");
    await grant(rep, "report:read", null);
    await grant(viewer, "lead:read", "all");
    await grant(mgr, "lead:write", "team");
    await c.query(
      `INSERT INTO invitations (id, organization_id, email, role_id, token_hash, expires_at, created_by, created_at)
       VALUES ($1, $2, 'old@example.test', $3, $4, now() + interval '1 day', $5, now() - interval '1 hour')`,
      [randomUUID(), a.orgId, rep, Buffer.from(randomUUID()), a.userId],
    );
  });
  await migrateUp({ ownerUrl: urls.owner, appPassword: "test-app-password", log: () => {} });
});

const grants = (roleId: string) =>
  asTenant(urls.app, a.orgId, async (c) =>
    Object.fromEntries(
      (
        await c.query<{ permission_key: string; scope: string | null }>(
          "SELECT permission_key, scope FROM role_permissions WHERE role_id = $1",
          [roleId],
        )
      ).rows.map((r) => [r.permission_key, r.scope]),
    ),
  );

describe("0012 access control (DB-ACC)", () => {
  it("DB-ACC-001 only Owner and Administrator stay locked; seeded roles remember their template", async () => {
    const rows = await asTenant(
      urls.app,
      a.orgId,
      async (c) =>
        (await c.query("SELECT key, is_system, template_key, status FROM roles ORDER BY key")).rows,
    );
    expect(rows).toEqual([
      { key: "owner", is_system: true, template_key: "owner", status: "active" },
      { key: "regional", is_system: false, template_key: null, status: "active" },
      { key: "sales_rep", is_system: false, template_key: "sales_rep", status: "active" },
      { key: "viewer", is_system: false, template_key: "viewer", status: "active" },
    ]);
  });

  it("DB-ACC-002 backfill keeps every existing ability: dashboard, report downloads, assigning within the write scope", async () => {
    expect(await grants(rep)).toMatchObject({
      "dashboard:read": null,
      "report:export": null,
      "lead:assign": "own",
      "deal:assign": "own",
    });
    expect(await grants(mgr)).toMatchObject({ "lead:assign": "team" });
    expect(await grants(viewer)).toEqual({ "lead:read": "all", "dashboard:read": null });
    // A locked full-access role holds every permission with full scope.
    const owner = await grants(a.roleId);
    const total = await asTenant(
      urls.app,
      a.orgId,
      async (c) => (await c.query("SELECT count(*)::int AS n FROM permissions")).rows[0].n,
    );
    expect(Object.keys(owner)).toHaveLength(total);
    expect(owner["invoice:assign"]).toBe("all");
  });

  it("DB-ACC-003 role names are unique per organization (case-insensitive); locked roles cannot be deactivated", async () => {
    await expect(
      asTenant(urls.app, a.orgId, (c) =>
        c.query("INSERT INTO roles (id, organization_id, key, name) VALUES ($1, $2, 'v2', 'VIEWER')", [
          randomUUID(),
          a.orgId,
        ]),
      ),
    ).rejects.toThrow(/roles_name_unique/);
    await expect(
      asTenant(urls.app, a.orgId, (c) =>
        c.query("UPDATE roles SET status = 'inactive' WHERE id = $1", [a.roleId]),
      ),
    ).rejects.toThrow(/roles_system_active/);
    const b = await seedOrg(urls.app, "access-b");
    // Another organization may reuse the name.
    await asTenant(urls.app, b.orgId, (c) =>
      c.query("INSERT INTO roles (id, organization_id, key, name) VALUES ($1, $2, 'viewer', 'Viewer')", [
        randomUUID(),
        b.orgId,
      ]),
    );
  });

  it("DB-ACC-004 existing invitations get lifecycle columns; invitations cannot be deleted by the app", async () => {
    await asTenant(urls.app, a.orgId, async (c) => {
      const inv = (await c.query("SELECT send_count, last_sent_at, created_at FROM invitations")).rows[0];
      expect(inv.send_count).toBe(1);
      expect(inv.last_sent_at).toEqual(inv.created_at);
    });
    await expect(asTenant(urls.app, a.orgId, (c) => c.query("DELETE FROM invitations"))).rejects.toThrow(
      /permission denied/,
    );
  });
});
