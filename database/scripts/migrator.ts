import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import pg from "pg";

/**
 * Minimal forward/backward SQL migration runner.
 * - Files: migrations/NNNN_name.up.sql and NNNN_name.down.sql.
 * - Each migration runs in its own transaction as the owner role (DATABASE_OWNER_URL).
 * - Applied migrations are recorded in schema_migrations with a checksum; editing an applied
 *   migration is detected and refused.
 */
const MIGRATIONS_DIR = join(import.meta.dirname, "..", "migrations");

export interface MigrateOptions {
  ownerUrl: string;
  appPassword?: string;
  log?: (msg: string) => void;
}

async function listMigrations(): Promise<{ id: string; up: string; down: string }[]> {
  const files = await readdir(MIGRATIONS_DIR);
  const ids = [
    ...new Set(files.filter((f) => f.endsWith(".up.sql")).map((f) => f.replace(/\.up\.sql$/, ""))),
  ].sort();
  return ids.map((id) => ({
    id,
    up: join(MIGRATIONS_DIR, `${id}.up.sql`),
    down: join(MIGRATIONS_DIR, `${id}.down.sql`),
  }));
}

async function checksum(sql: string): Promise<string> {
  const { createHash } = await import("node:crypto");
  return createHash("sha256").update(sql).digest("hex");
}

async function withClient<T>(url: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

async function ensureTable(c: pg.Client) {
  await c.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
}

export async function migrateUp({
  ownerUrl,
  appPassword,
  log = console.log,
}: MigrateOptions): Promise<string[]> {
  return withClient(ownerUrl, async (c) => {
    await ensureTable(c);
    const applied = new Map(
      (
        await c.query<{ id: string; checksum: string }>("SELECT id, checksum FROM schema_migrations")
      ).rows.map((r) => [r.id, r.checksum]),
    );
    const ran: string[] = [];
    for (const m of await listMigrations()) {
      const sql = await readFile(m.up, "utf8");
      const sum = await checksum(sql);
      const existing = applied.get(m.id);
      if (existing) {
        if (existing !== sum)
          throw new Error(
            `Applied migration ${m.id} was modified (checksum mismatch). Add a new migration instead.`,
          );
        continue;
      }
      await c.query("BEGIN");
      try {
        await c.query(sql);
        await c.query("INSERT INTO schema_migrations (id, checksum) VALUES ($1, $2)", [m.id, sum]);
        await c.query("COMMIT");
      } catch (err) {
        await c.query("ROLLBACK");
        throw new Error(`Migration ${m.id} failed: ${(err as Error).message}`, { cause: err });
      }
      log(`applied ${m.id}`);
      ran.push(m.id);
    }
    if (appPassword) {
      await c.query(`ALTER ROLE veyra_app WITH LOGIN PASSWORD ${c.escapeLiteral(appPassword)}`);
    }
    return ran;
  });
}

export async function migrateDown({ ownerUrl, log = console.log }: MigrateOptions): Promise<string | null> {
  return withClient(ownerUrl, async (c) => {
    await ensureTable(c);
    const last = (await c.query<{ id: string }>("SELECT id FROM schema_migrations ORDER BY id DESC LIMIT 1"))
      .rows[0];
    if (!last) return null;
    const m = (await listMigrations()).find((x) => x.id === last.id);
    if (!m) throw new Error(`No files for applied migration ${last.id}`);
    const sql = await readFile(m.down, "utf8");
    await c.query("BEGIN");
    try {
      await c.query(sql);
      await c.query("DELETE FROM schema_migrations WHERE id = $1", [m.id]);
      await c.query("COMMIT");
    } catch (err) {
      await c.query("ROLLBACK");
      throw err;
    }
    log(`reverted ${m.id}`);
    return m.id;
  });
}

/**
 * Drop and recreate the target database. Refuses to run when NODE_ENV=production, and only
 * touches databases whose name starts with "veyra_sales", so it can never drop another
 * application's database (docs/architecture/PROJECT_BOUNDARY.md).
 */
export async function resetDatabase(ownerUrl: string): Promise<void> {
  if (process.env.NODE_ENV === "production") throw new Error("Refusing to reset a production database");
  const url = new URL(ownerUrl);
  const dbName = url.pathname.slice(1);
  if (!dbName.startsWith("veyra_sales")) {
    throw new Error(`Refusing to reset "${dbName}": only databases named veyra_sales* belong to VEYRA Sales`);
  }
  url.pathname = "/postgres";
  await withClient(url.toString(), async (c) => {
    await c.query(`DROP DATABASE IF EXISTS ${c.escapeIdentifier(dbName)} WITH (FORCE)`);
    await c.query(`CREATE DATABASE ${c.escapeIdentifier(dbName)}`);
  });
}
