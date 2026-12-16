import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { resetDatabase } from "./migrator.js";

/**
 * Backup and restore drill (Phase 7c, docs/operations/BACKUP_AND_RESTORE.md).
 *
 * Takes a logical backup of a VEYRA Sales database with pg_dump (custom format), restores it into
 * a new, empty database with pg_restore, and then proves the copy is the same and still safe:
 * - every table has the same number of rows and the same content (a checksum of every row);
 * - the same migrations are recorded;
 * - row-level security is still forced on the same tables, the audit log is still append-only,
 *   and the app role still sees only its own organization's rows.
 *
 * The connection must be able to read every row: a superuser or a role with BYPASSRLS (on Amazon
 * RDS, a dedicated backup role with BYPASSRLS). pg_dump refuses otherwise rather than produce a
 * silently partial backup.
 */
export interface DrillOptions {
  /** Owner (or backup role) URL of the database to back up. */
  sourceUrl: string;
  /** Name of the database to restore into. It is dropped and re-created; must start with veyra_sales. */
  targetDb: string;
  /** Password of veyra_app, to check tenant isolation in the restored copy. Omit to skip that check. */
  appPassword?: string;
  pgDump?: string;
  pgRestore?: string;
  log?: (msg: string) => void;
}

export interface TableCheck {
  table: string;
  rows: number;
  checksum: string;
}

export interface DrillReport {
  source: string;
  target: string;
  backupBytes: number;
  backupSeconds: number;
  restoreSeconds: number;
  tables: number;
  rows: number;
  mismatches: string[];
  migrations: string[];
  rlsForced: number;
  auditAppendOnly: boolean;
  tenantIsolation: "checked" | "skipped";
  ok: boolean;
}

function run(cmd: string, args: string[], env: NodeJS.ProcessEnv): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { env, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`${cmd} exited with ${code}: ${stderr.trim()}`)),
    );
  });
}

async function withClient<T>(url: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

/** Row count and content checksum of every table, read with row security off. */
export async function snapshot(url: string): Promise<TableCheck[]> {
  return withClient(url, async (c) => {
    await c.query("SET row_security = off");
    const { rows: tables } = await c.query<{ relname: string }>(
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') ORDER BY c.relname`,
    );
    const out: TableCheck[] = [];
    for (const { relname } of tables) {
      const { rows } = await c.query<{ n: number; sum: string }>(
        `SELECT count(*)::int AS n,
                md5(coalesce(string_agg(h, '' ORDER BY h), '')) AS sum
           FROM (SELECT md5(t::text) AS h FROM ${pg.escapeIdentifier(relname)} t) x`,
      );
      out.push({ table: relname, rows: rows[0]!.n, checksum: rows[0]!.sum });
    }
    return out;
  });
}

/** Major version of a pg_dump or pg_restore binary, from its --version output. */
function toolMajor(cmd: string): number {
  const out = execFileSync(cmd, ["--version"], { encoding: "utf8" });
  const m = /(\d+)(?:\.\d+)?/.exec(out);
  if (!m) throw new Error(`cannot read the version of ${cmd}: ${out.trim()}`);
  return Number(m[1]);
}

/**
 * Picks the client tool matching the server's major version. A newer pg_dump writes settings an
 * older server rejects on restore (pg_dump 17 emits transaction_timeout, unknown to PostgreSQL 16),
 * and an older one refuses a newer server. Debian and Ubuntu install each version under
 * /usr/lib/postgresql/<major>/bin; otherwise the tool on PATH must already match.
 */
export function pgTool(name: "pg_dump" | "pg_restore", serverMajor: number): string {
  const versioned = `/usr/lib/postgresql/${serverMajor}/bin/${name}`;
  const cmd = existsSync(versioned) ? versioned : name;
  const major = toolMajor(cmd);
  if (major !== serverMajor)
    throw new Error(
      `${cmd} is version ${major} but the server is PostgreSQL ${serverMajor}: install the matching client tools (for example postgresql-client-${serverMajor})`,
    );
  return cmd;
}

const urlFor = (base: string, db: string) => {
  const u = new URL(base);
  u.pathname = `/${db}`;
  return u.toString();
};

export async function runDrill(o: DrillOptions): Promise<DrillReport> {
  const log = o.log ?? console.log;
  if (!o.targetDb.startsWith("veyra_sales")) throw new Error("The restore target must be named veyra_sales*");
  const source = new URL(o.sourceUrl);
  const targetUrl = urlFor(o.sourceUrl, o.targetDb);
  // pg_dump and pg_restore take the password from the environment, never from the command line.
  const env = { ...process.env, PGPASSWORD: decodeURIComponent(source.password) };
  const conn = (db: string) => [
    "--host",
    source.hostname || "localhost",
    "--port",
    source.port || "5432",
    "--username",
    decodeURIComponent(source.username) || "postgres",
    "--dbname",
    db,
  ];

  const dir = await mkdtemp(join(tmpdir(), "veyra-drill-"));
  const file = join(dir, "backup.dump");
  try {
    const before = await snapshot(o.sourceUrl);
    const serverMajor = await withClient(o.sourceUrl, async (c) =>
      Math.floor(Number((await c.query("SHOW server_version_num")).rows[0].server_version_num) / 10000),
    );

    log(`Backing up ${source.pathname.slice(1)} ...`);
    let t = performance.now();
    await run(
      o.pgDump ?? pgTool("pg_dump", serverMajor),
      [...conn(source.pathname.slice(1)), "--format=custom", "--file", file],
      env,
    );
    const backupSeconds = (performance.now() - t) / 1000;
    const backupBytes = (await stat(file)).size;

    log(`Restoring into ${o.targetDb} ...`);
    await resetDatabase(targetUrl);
    t = performance.now();
    await run(
      o.pgRestore ?? pgTool("pg_restore", serverMajor),
      [...conn(o.targetDb), "--exit-on-error", "--single-transaction", file],
      env,
    );
    const restoreSeconds = (performance.now() - t) / 1000;

    const after = await snapshot(targetUrl);
    const mismatches: string[] = [];
    const afterBy = new Map(after.map((x) => [x.table, x]));
    for (const b of before) {
      const a = afterBy.get(b.table);
      if (!a) mismatches.push(`${b.table}: missing`);
      else if (a.rows !== b.rows) mismatches.push(`${b.table}: ${b.rows} rows, restored ${a.rows}`);
      else if (a.checksum !== b.checksum) mismatches.push(`${b.table}: content differs`);
    }
    for (const a of after)
      if (!before.some((b) => b.table === a.table)) mismatches.push(`${a.table}: unexpected`);

    const checks = await withClient(targetUrl, async (c) => {
      const migrations = (
        await c.query<{ id: string }>("SELECT id FROM schema_migrations ORDER BY id")
      ).rows.map((r) => r.id);
      const rls = await c.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relrowsecurity AND c.relforcerowsecurity`,
      );
      const srcRls = await withClient(o.sourceUrl, (s) =>
        s.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relrowsecurity AND c.relforcerowsecurity`,
        ),
      );
      if (rls.rows[0]!.n !== srcRls.rows[0]!.n)
        mismatches.push(`row-level security forced on ${rls.rows[0]!.n} tables, source ${srcRls.rows[0]!.n}`);
      // The audit log must still refuse changes (trigger restored and enabled).
      let auditAppendOnly: boolean;
      await c.query("BEGIN");
      try {
        await c.query("SET LOCAL row_security = off");
        await c.query("UPDATE audit_logs SET action = action WHERE id = (SELECT id FROM audit_logs LIMIT 1)");
        const any = await c.query("SELECT 1 FROM audit_logs LIMIT 1");
        auditAppendOnly = any.rowCount === 0; // nothing to update: vacuously true
      } catch {
        auditAppendOnly = true;
      } finally {
        await c.query("ROLLBACK");
      }
      if (!auditAppendOnly) mismatches.push("audit_logs accepted an update after restore");
      return { migrations, rlsForced: rls.rows[0]!.n, auditAppendOnly };
    });

    let tenantIsolation: DrillReport["tenantIsolation"] = "skipped";
    if (o.appPassword) {
      const app = new URL(targetUrl);
      app.username = "veyra_app";
      app.password = o.appPassword;
      await withClient(app.toString(), async (c) => {
        const ids = await withClient(targetUrl, async (s) => {
          await s.query("SET row_security = off");
          return (await s.query<{ id: string }>("SELECT id FROM organizations ORDER BY id LIMIT 2")).rows;
        });
        const none = await c.query<{ n: number }>("SELECT count(*)::int AS n FROM organizations");
        if (none.rows[0]!.n !== 0) mismatches.push("the app role sees organizations without a tenant");
        for (const { id } of ids) {
          await c.query("BEGIN");
          await c.query("SELECT set_config('app.org_id', $1, true)", [id]);
          const seen = await c.query<{ id: string }>("SELECT id FROM organizations");
          await c.query("ROLLBACK");
          if (seen.rows.length !== 1 || seen.rows[0]!.id !== id)
            mismatches.push(`the app role in organization ${id} sees ${seen.rows.length} organizations`);
        }
      });
      tenantIsolation = "checked";
    }

    const report: DrillReport = {
      source: source.pathname.slice(1),
      target: o.targetDb,
      backupBytes,
      backupSeconds: Math.round(backupSeconds * 100) / 100,
      restoreSeconds: Math.round(restoreSeconds * 100) / 100,
      tables: before.length,
      rows: before.reduce((s, x) => s + x.rows, 0),
      mismatches,
      migrations: checks.migrations,
      rlsForced: checks.rlsForced,
      auditAppendOnly: checks.auditAppendOnly,
      tenantIsolation,
      ok: mismatches.length === 0,
    };
    log(JSON.stringify(report, null, 2));
    return report;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
