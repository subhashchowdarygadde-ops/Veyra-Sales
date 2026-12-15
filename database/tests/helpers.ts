import { randomUUID } from "node:crypto";
import pg from "pg";
import { migrateDown, migrateUp, resetDatabase } from "../scripts/migrator.js";

/** Test DBs are created from TEST_DATABASE_OWNER_URL's server with the given database name. */
export function testUrls(dbName: string) {
  const base = new URL(process.env.TEST_DATABASE_OWNER_URL ?? "postgres://postgres@localhost:5432/postgres");
  base.pathname = `/${dbName}`;
  const owner = base.toString();
  const app = new URL(owner);
  app.username = "veyra_app";
  app.password = "test-app-password";
  return { owner, app: app.toString() };
}

export async function freshDatabase(dbName: string) {
  const urls = testUrls(dbName);
  await resetDatabase(urls.owner);
  await migrateUp({ ownerUrl: urls.owner, appPassword: "test-app-password", log: () => {} });
  return urls;
}

/**
 * Revert migrations until `keep` is the latest one applied, so a test can create data the way it
 * existed before a later migration and then prove what that migration does with it.
 */
export async function revertTo(ownerUrl: string, keep: string) {
  for (;;) {
    const reverted = await migrateDown({ ownerUrl, log: () => {} });
    if (reverted === null) throw new Error(`migration ${keep} is not applied`);
    if (reverted.localeCompare(keep) <= 0) throw new Error(`reverted past ${keep}`);
    // The next one down is `keep` when the reverted one is its immediate successor.
    const next = Number(reverted.slice(0, 4)) - 1;
    if (next === Number(keep.slice(0, 4))) return;
  }
}

/** Run `fn` in a transaction as the app role with app.org_id set (or unset when orgId is null). */
export async function asTenant<T>(
  appUrl: string,
  orgId: string | null,
  fn: (c: pg.Client) => Promise<T>,
): Promise<T> {
  const c = new pg.Client({ connectionString: appUrl });
  await c.connect();
  try {
    await c.query("BEGIN");
    if (orgId) await c.query("SELECT set_config('app.org_id', $1, true)", [orgId]);
    const result = await fn(c);
    await c.query("COMMIT");
    return result;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    await c.end();
  }
}

export async function seedOrg(appUrl: string, slug: string) {
  const orgId = randomUUID();
  const userId = randomUUID();
  const memberId = randomUUID();
  const roleId = randomUUID();
  await asTenant(appUrl, orgId, async (c) => {
    await c.query("INSERT INTO users (id, email, name) VALUES ($1, $2, $3)", [
      userId,
      `${slug}@example.test`,
      slug,
    ]);
    // An India GST organization. Since 0005_global, country, timezone, currency and financial year
    // have no defaults (the API fills them from the country pack); before it, the defaults apply.
    const global = await c.query(
      "SELECT 1 FROM information_schema.columns WHERE table_name = 'organizations' AND column_name = 'tax_regime'",
    );
    if (global.rowCount)
      await c.query(
        `INSERT INTO organizations (id, slug, legal_name, display_name, country, timezone, locale, default_currency,
           fy_start_month, tax_regime) VALUES ($1, $2, $3, $3, 'IN', 'Asia/Kolkata', 'en-IN', 'INR', 4, 'in_gst')`,
        [orgId, slug, slug],
      );
    else
      await c.query(
        "INSERT INTO organizations (id, slug, legal_name, display_name) VALUES ($1, $2, $3, $3)",
        [orgId, slug, slug],
      );
    await c.query("INSERT INTO organization_members (id, organization_id, user_id) VALUES ($1, $2, $3)", [
      memberId,
      orgId,
      userId,
    ]);
    await c.query(
      "INSERT INTO roles (id, organization_id, key, name, is_system) VALUES ($1, $2, 'owner', 'Owner', true)",
      [roleId, orgId],
    );
    await c.query("INSERT INTO member_roles (organization_id, member_id, role_id) VALUES ($1, $2, $3)", [
      orgId,
      memberId,
      roleId,
    ]);
    await c.query(
      "INSERT INTO audit_logs (id, organization_id, actor_type, actor_id, action, entity_type, entity_id) VALUES ($1, $2, 'user', $3, 'organization.created', 'organization', $2)",
      [randomUUID(), orgId, userId],
    );
  });
  return { orgId, userId, memberId, roleId };
}
