import { randomUUID } from "node:crypto";
import pg from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { migrateDown, migrateUp, resetDatabase } from "../scripts/migrator.js";
import { asTenant, freshDatabase, seedOrg } from "./helpers.js";

let urls: { owner: string; app: string };
let a: Awaited<ReturnType<typeof seedOrg>>;
let b: Awaited<ReturnType<typeof seedOrg>>;

beforeAll(async () => {
  urls = await freshDatabase("veyra_sales_dbtest");
  a = await seedOrg(urls.app, "org-alpha");
  b = await seedOrg(urls.app, "org-beta");
});

const TENANT_TABLES = ["organization_members", "roles", "member_roles", "audit_logs", "organizations"];

describe("tenant isolation via row-level security (DB-RLS-001..006)", () => {
  it("sees no tenant rows when no tenant is set", async () => {
    await asTenant(urls.app, null, async (c) => {
      for (const t of TENANT_TABLES) {
        const { rows } = await c.query(`SELECT count(*)::int AS n FROM ${t}`);
        expect(rows[0].n, t).toBe(0);
      }
    });
  });

  it("sees only its own tenant's rows", async () => {
    await asTenant(urls.app, a.orgId, async (c) => {
      for (const t of TENANT_TABLES) {
        const { rows } = await c.query(`SELECT count(*)::int AS n FROM ${t}`);
        expect(rows[0].n, t).toBe(1);
      }
      const { rows } = await c.query("SELECT id FROM roles WHERE id = $1", [b.roleId]);
      expect(rows).toHaveLength(0);
    });
  });

  it("cannot insert rows for another tenant", async () => {
    await expect(
      asTenant(urls.app, a.orgId, (c) =>
        c.query("INSERT INTO roles (id, organization_id, key, name) VALUES ($1, $2, 'sneaky', 'Sneaky')", [
          randomUUID(),
          b.orgId,
        ]),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("cannot update or delete another tenant's rows (zero rows affected)", async () => {
    await asTenant(urls.app, a.orgId, async (c) => {
      const upd = await c.query("UPDATE roles SET name = 'pwned' WHERE id = $1", [b.roleId]);
      expect(upd.rowCount).toBe(0);
      const del = await c.query("DELETE FROM member_roles WHERE role_id = $1", [b.roleId]);
      expect(del.rowCount).toBe(0);
    });
    await asTenant(urls.app, b.orgId, async (c) => {
      const { rows } = await c.query("SELECT name FROM roles WHERE id = $1", [b.roleId]);
      expect(rows[0].name).toBe("Owner");
    });
  });

  it("composite foreign keys stop cross-tenant references even for the owner role", async () => {
    const owner = new pg.Client({ connectionString: urls.owner });
    await owner.connect();
    try {
      await expect(
        owner.query("INSERT INTO member_roles (organization_id, member_id, role_id) VALUES ($1, $2, $3)", [
          a.orgId,
          a.memberId,
          b.roleId,
        ]),
      ).rejects.toThrow(/foreign key/);
    } finally {
      await owner.end();
    }
  });

  it("membership lookup function returns only the given user's organizations", async () => {
    await asTenant(urls.app, null, async (c) => {
      const { rows } = await c.query("SELECT organization_id FROM app_user_memberships($1)", [a.userId]);
      expect(rows.map((r) => r.organization_id)).toEqual([a.orgId]);
    });
  });
});

describe("audit log is append-only (DB-AUD-001)", () => {
  it("the app role cannot update or delete audit rows", async () => {
    await expect(
      asTenant(urls.app, a.orgId, (c) => c.query("UPDATE audit_logs SET action = 'x'")),
    ).rejects.toThrow(/permission denied/);
    await expect(asTenant(urls.app, a.orgId, (c) => c.query("DELETE FROM audit_logs"))).rejects.toThrow(
      /permission denied/,
    );
  });
  it("even the owner role is blocked by the trigger", async () => {
    const owner = new pg.Client({ connectionString: urls.owner });
    await owner.connect();
    try {
      await expect(owner.query("DELETE FROM audit_logs")).rejects.toThrow(/append-only/);
    } finally {
      await owner.end();
    }
  });
});

describe("constraints (DB-CON-001)", () => {
  it("rejects a GSTIN whose state code differs from the registration state", async () => {
    await expect(
      asTenant(urls.app, a.orgId, (c) =>
        c.query(
          `INSERT INTO tax_registrations (id, organization_id, country, tax_id_type, tax_id, region_code, legal_name,
             address_line1, city, postal_code)
           VALUES ($1, $2, 'IN', 'IN_GSTIN', '27AAPFU0939F1ZV', '29', 'Alpha', 'Street 1', 'Bengaluru', '560001')`,
          [randomUUID(), a.orgId],
        ),
      ),
    ).rejects.toThrow(/check constraint/);
  });
});

describe("migrations (DB-MIG-001)", () => {
  it("round-trips every migration down and back up on a fresh database", async () => {
    const fresh = await freshDatabase("veyra_sales_migtest");
    const log = () => {};
    expect(await migrateDown({ ownerUrl: fresh.owner, log })).toBe("0012_access_control");
    expect(await migrateDown({ ownerUrl: fresh.owner, log })).toBe("0011_performance");
    expect(await migrateDown({ ownerUrl: fresh.owner, log })).toBe("0010_security");
    expect(await migrateDown({ ownerUrl: fresh.owner, log })).toBe("0009_automation");
    expect(await migrateDown({ ownerUrl: fresh.owner, log })).toBe("0008_portal");
    expect(await migrateDown({ ownerUrl: fresh.owner, log })).toBe("0007_subscriptions");
    expect(await migrateDown({ ownerUrl: fresh.owner, log })).toBe("0006_online_payments");
    expect(await migrateDown({ ownerUrl: fresh.owner, log })).toBe("0005_global");
    expect(await migrateDown({ ownerUrl: fresh.owner, log })).toBe("0004_billing");
    expect(await migrateDown({ ownerUrl: fresh.owner, log })).toBe("0003_sales");
    expect(await migrateDown({ ownerUrl: fresh.owner, log })).toBe("0002_crm");
    expect(await migrateDown({ ownerUrl: fresh.owner, log })).toBe("0001_platform");
    expect(await migrateDown({ ownerUrl: fresh.owner, log })).toBeNull();
    expect(await migrateUp({ ownerUrl: fresh.owner, log })).toEqual([
      "0001_platform",
      "0002_crm",
      "0003_sales",
      "0004_billing",
      "0005_global",
      "0006_online_payments",
      "0007_subscriptions",
      "0008_portal",
      "0009_automation",
      "0010_security",
      "0011_performance",
      "0012_access_control",
    ]);
  });
});

describe("project boundary (DB-BND-001)", () => {
  it("refuses to reset a database that does not belong to VEYRA Sales", async () => {
    await expect(resetDatabase("postgres://postgres@localhost:5432/tracker")).rejects.toThrow(
      /only databases named veyra_sales/,
    );
    await expect(resetDatabase("postgres://postgres@localhost:5432/postgres")).rejects.toThrow(
      /only databases named veyra_sales/,
    );
  });
});
