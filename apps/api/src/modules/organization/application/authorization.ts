import type { Tx } from "../../../shared/db.js";
import { AppError, forbidden, validation } from "../../../shared/errors.js";
import { PERMISSION_CATALOGUE } from "../domain/permission-catalogue.js";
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
    if (!scope)
      throw new AppError(
        "forbidden",
        `Your role doesn't allow this (${permissionLabel(permission)}). Ask an administrator if you need it.`,
        [{ code: "missing_permission", message: permission }],
      );
    return scope;
  }

  /** True when the grant exists with at least `scope` (unscoped permissions ignore the scope). */
  covers(permission: string, scope: RecordScope | null): boolean {
    if (!this.map.has(permission)) return false;
    const held = this.map.get(permission);
    if (held === null || held === undefined || scope === null) return true;
    return SCOPE_RANK[held] >= SCOPE_RANK[scope];
  }

  keys(): string[] {
    return [...this.map.keys()];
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
       JOIN roles r ON r.id = mr.role_id AND r.status = 'active'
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

export async function isOwner(tx: Tx, memberId: string): Promise<boolean> {
  const { rows } = await tx.query(
    "SELECT 1 FROM member_roles mr JOIN roles r ON r.id = mr.role_id WHERE mr.member_id = $1 AND r.key = 'owner'",
    [memberId],
  );
  return rows.length > 0;
}

export interface GrantLike {
  permission: string;
  scope: RecordScope | null;
}

const ACTION_LABEL = new Map(
  PERMISSION_CATALOGUE.flatMap((m) =>
    m.actions.flatMap((a) => a.permissions.map((p) => [p, `${m.label}: ${a.label}`] as const)),
  ),
);
/** Plain-language name of a permission, e.g. "Invoices: Void issued invoices". */
export const permissionLabel = (permission: string) => ACTION_LABEL.get(permission) ?? permission;

/**
 * Privilege-escalation guard: a member can only hand out access (in a role they edit, or a role
 * they give someone) that they hold themselves, with at least the same record scope. Owners are
 * exempt; Administrators hold everything, so in practice the guard limits delegated admins.
 */
export function assertWithinOwnAccess(caller: Grants, callerIsOwner: boolean, grants: GrantLike[]): void {
  if (callerIsOwner) return;
  const missing = grants.filter((g) => !caller.covers(g.permission, g.scope));
  if (missing.length) {
    const names = [...new Set(missing.map((g) => permissionLabel(g.permission)))];
    throw forbidden(
      `You can only give access you have yourself. Missing: ${names.slice(0, 5).join("; ")}${
        names.length > 5 ? ` and ${names.length - 5} more` : ""
      }`,
    );
  }
}

export interface AssignableRole {
  id: string;
  key: string;
  name: string;
}

/**
 * A role the caller may give to someone (invitation or role change): it exists in this
 * organization, is active, is Owner only when the caller is an owner, and grants nothing beyond the
 * caller's own access.
 */
export async function assignableRole(
  tx: Tx,
  caller: Grants,
  callerIsOwner: boolean,
  roleId: string,
  field = "role_id",
): Promise<AssignableRole> {
  const { rows } = await tx.query<AssignableRole & { status: string }>(
    "SELECT id, key, name, status FROM roles WHERE id = $1",
    [roleId],
  );
  const role = rows[0];
  if (!role) throw validation("Unknown role", [{ field, code: "unknown_role", message: "Choose a role" }]);
  if (role.status !== "active")
    throw validation(`The role "${role.name}" is deactivated`, [
      { field, code: "inactive_role", message: "Choose an active role" },
    ]);
  if (role.key === "owner" && !callerIsOwner)
    throw forbidden("Only an owner can give someone the Owner role");
  if (!callerIsOwner) {
    const { rows: g } = await tx.query<GrantLike>(
      "SELECT permission_key AS permission, scope FROM role_permissions WHERE role_id = $1",
      [role.id],
    );
    try {
      assertWithinOwnAccess(caller, false, g);
    } catch {
      throw forbidden(`You can't give the role "${role.name}": it has access you don't have yourself`);
    }
  }
  return { id: role.id, key: role.key, name: role.name };
}
