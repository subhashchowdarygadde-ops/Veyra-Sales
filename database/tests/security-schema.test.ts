import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { freshDatabase } from "./helpers.js";

/**
 * Whole-schema security checks (Phase 7b, docs/security/SECURITY_REVIEW.md). They look at every
 * table and function the migrations create, so a future migration that forgets row-level security
 * or widens the app role's rights fails here, not in production.
 */
let owner: pg.Client;

/** Global identity tables, reached only without a tenant. Everything else must belong to a tenant. */
const GLOBAL_TABLES = ["password_resets", "permissions", "schema_migrations", "sessions", "users"];

beforeAll(async () => {
  const urls = await freshDatabase("veyra_sales_securitytest");
  owner = new pg.Client({ connectionString: urls.owner });
  await owner.connect();
});
afterAll(async () => owner.end());

describe("database security (DB-SEC)", () => {
  it("DB-SEC-001 every table but the global identity tables is tenant-scoped with forced row-level security", async () => {
    const { rows } = await owner.query<{
      relname: string;
      rls: boolean;
      forced: boolean;
      has_org: boolean;
      policies: number;
    }>(
      `SELECT c.relname, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
              EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'organization_id' AND NOT a.attisdropped) AS has_org,
              (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS policies
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') ORDER BY c.relname`,
    );
    expect(rows.length).toBeGreaterThan(50);
    const unprotected = rows
      .filter((r) => !GLOBAL_TABLES.includes(r.relname))
      .filter((r) => !(r.rls && r.forced && r.policies > 0 && (r.has_org || r.relname === "organizations")))
      .map((r) => r.relname);
    expect(unprotected).toEqual([]);
    expect(rows.filter((r) => GLOBAL_TABLES.includes(r.relname)).map((r) => r.relname)).toEqual(
      GLOBAL_TABLES,
    );
  });

  it("DB-SEC-002 the app role cannot bypass row-level security, change the schema, or delete identity records", async () => {
    const { rows } = await owner.query(
      "SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolreplication FROM pg_roles WHERE rolname = 'veyra_app'",
    );
    expect(rows[0]).toEqual({
      rolsuper: false,
      rolbypassrls: false,
      rolcreatedb: false,
      rolcreaterole: false,
      rolreplication: false,
    });
    const priv = await owner.query<{ create: boolean; owns: number }>(
      `SELECT has_schema_privilege('veyra_app', 'public', 'CREATE') AS create,
              (SELECT count(*)::int FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner WHERE r.rolname = 'veyra_app') AS owns`,
    );
    expect(priv.rows[0]).toEqual({ create: false, owns: 0 });
    const deletes = await owner.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.role_table_grants
        WHERE grantee = 'veyra_app' AND privilege_type IN ('DELETE', 'TRUNCATE') AND table_name = ANY($1)`,
      [["users", "sessions", "password_resets", "audit_logs", "schema_migrations"]],
    );
    expect(deletes.rows).toEqual([]);
    // Password reset links can be marked used, nothing else.
    const cols = await owner.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.column_privileges
        WHERE grantee = 'veyra_app' AND table_name = 'password_resets' AND privilege_type = 'UPDATE'`,
    );
    expect(cols.rows.map((r) => r.column_name)).toEqual(["used_at"]);
  });

  it("DB-SEC-003 every SECURITY DEFINER function pins its search_path and is not executable by PUBLIC", async () => {
    const { rows } = await owner.query<{ proname: string; pinned: boolean; public_exec: boolean }>(
      `SELECT p.proname,
              EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, '{}')) c WHERE c LIKE 'search_path=%') AS pinned,
              has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.prosecdef ORDER BY p.proname`,
    );
    expect(rows.length).toBeGreaterThan(10);
    expect(rows.filter((r) => !r.pinned).map((r) => r.proname)).toEqual([]);
    expect(rows.filter((r) => r.public_exec).map((r) => r.proname)).toEqual([]);
  });
});
