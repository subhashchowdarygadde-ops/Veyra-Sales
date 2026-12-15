import pg from "pg";

/**
 * Database access. The API connects as `veyra_app`, which is subject to row-level security.
 *
 * Every query that touches tenant data must run inside `withTenant`, which opens a transaction
 * and sets `app.org_id` with SET LOCAL semantics (set_config(..., true)). The setting disappears at
 * COMMIT/ROLLBACK, so a pooled connection can never leak one tenant's context into another request.
 */
export type Db = pg.Pool;
export type Tx = pg.PoolClient;

export function createPool(connectionString: string, max: number): Db {
  const pool = new pg.Pool({ connectionString, max });
  // NUMERIC (oid 1700) stays a string: money never becomes a JS float.
  pg.types.setTypeParser(1700, (v) => v);
  // DATE (oid 1082) stays 'YYYY-MM-DD': calendar dates must not shift through JS Date/timezones.
  pg.types.setTypeParser(1082, (v) => v);
  return pool;
}

async function inTransaction<T>(db: Db, orgId: string | null, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    if (orgId) await client.query("SELECT set_config('app.org_id', $1, true)", [orgId]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/** Run `fn` in a transaction scoped to one tenant. */
export function withTenant<T>(db: Db, orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return inTransaction(db, orgId, fn);
}

/**
 * Run `fn` in a transaction with no tenant set. Only for global tables (users, sessions) and the
 * narrow SECURITY DEFINER lookup functions. Tenant tables return no rows here, by design.
 */
export function withoutTenant<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return inTransaction(db, null, fn);
}

/** Postgres error helpers. */
export function isUniqueViolation(err: unknown, constraint?: string): boolean {
  const e = err as { code?: string; constraint?: string };
  return e?.code === "23505" && (!constraint || e.constraint === constraint);
}
