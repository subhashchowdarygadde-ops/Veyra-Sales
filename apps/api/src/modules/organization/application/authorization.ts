import type { Tx } from "../../../shared/db.js";
import { forbidden } from "../../../shared/errors.js";
import { SCOPE_RANK, type RecordScope } from "../domain/default-roles.js";

/**
 * Effective permissions of a member: union of all their roles' grants. When roles grant the same
 * scoped permission with different scopes, the widest scope wins.
 * Contract: docs/integration-contracts/authorization-contract.md.
 */
export class Grants {
  constructor(private readonly map: ReadonlyMap<string, RecordScope | null>) {}

  has(permission: string): boolean {
    return this.map.has(permission);
  }

  /** Scope for a scoped permission, or null when not granted. */
  scope(permission: string): RecordScope | null {
    if (!this.map.has(permission)) return null;
    return this.map.get(permission) ?? "all";
  }

  /** Throws 403 unless granted; returns the record scope. */
  require(permission: string): RecordScope {
    const scope = this.scope(permission);
    if (!scope) throw forbidden(`Missing permission ${permission}`);
    return scope;
  }

  toJSON(): Record<string, RecordScope | null> {
    return Object.fromEntries(this.map);
  }
}

export async function loadGrants(tx: Tx, memberId: string): Promise<Grants> {
  const { rows } = await tx.query<{ permission_key: string; scope: RecordScope | null; scoped: boolean }>(
    `SELECT rp.permission_key, rp.scope, p.scoped
       FROM member_roles mr
       JOIN organization_members m ON m.id = mr.member_id AND m.status = 'active'
       JOIN role_permissions rp ON rp.role_id = mr.role_id
       JOIN permissions p ON p.key = rp.permission_key
      WHERE mr.member_id = $1`,
    [memberId],
  );
  const map = new Map<string, RecordScope | null>();
  for (const row of rows) {
    if (!row.scoped) {
      map.set(row.permission_key, null);
      continue;
    }
    const scope = row.scope ?? "all";
    const current = map.get(row.permission_key);
    if (!current || SCOPE_RANK[scope] > SCOPE_RANK[current]) map.set(row.permission_key, scope);
  }
  return new Grants(map);
}

/**
 * Member ids whose records the caller may see for a given scope.
 * own -> [self]; team -> everyone sharing a team with the caller (plus self); all -> null (no filter).
 */
export async function visibleOwnerIds(
  tx: Tx,
  memberId: string,
  scope: RecordScope,
): Promise<string[] | null> {
  if (scope === "all") return null;
  if (scope === "own") return [memberId];
  const { rows } = await tx.query<{ member_id: string }>(
    `SELECT DISTINCT tm2.member_id
       FROM team_members tm1
       JOIN team_members tm2 ON tm2.team_id = tm1.team_id
      WHERE tm1.member_id = $1`,
    [memberId],
  );
  const ids = new Set(rows.map((r) => r.member_id));
  ids.add(memberId);
  return [...ids];
}
