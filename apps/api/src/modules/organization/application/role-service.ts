import { writeAudit } from "../../../shared/audit.js";
import type { RequestContext } from "../../../shared/context.js";
import { isUniqueViolation, withTenant, type Db, type Tx } from "../../../shared/db.js";
import { conflict, forbidden, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { LOCKED_ROLE_KEYS, ROLE_TEMPLATES, SCOPE_RANK, type RecordScope } from "../domain/default-roles.js";
import { impliedPermissions, PERMISSION_CATALOGUE, RECORD_SCOPES } from "../domain/permission-catalogue.js";
import { assertWithinOwnAccess, isOwner, loadGrants, type GrantLike, type Grants } from "./authorization.js";

export interface RoleGrantInput {
  permission: string;
  scope?: RecordScope | null;
}

export interface RoleView {
  id: string;
  key: string;
  name: string;
  description: string;
  is_system: boolean;
  status: "active" | "inactive";
  template_key: string | null;
  member_count: number;
  open_invitation_count: number;
  created_at: Date;
  updated_at: Date;
  grants: { permission: string; scope: RecordScope | null }[];
}

const IMPLIED = impliedPermissions();

export class RoleService {
  constructor(private readonly db: Db) {}

  async permissionCatalogue(ctx: RequestContext) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("role:read");
      return (await tx.query("SELECT key, description, scoped FROM permissions ORDER BY key")).rows;
    });
  }

  /**
   * Everything the Roles & Permissions screens need, in plain language: modules and their actions
   * (with whether record access applies), the record-access levels, and role templates.
   */
  async catalogue(ctx: RequestContext) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("role:read");
      const scoped = await scopedMap(tx);
      return {
        modules: PERMISSION_CATALOGUE.map((m) => ({
          ...m,
          actions: m.actions.map((a) => ({
            ...a,
            requires: a.requires ?? [],
            sensitive: a.sensitive ?? false,
            scoped: a.permissions.some((p) => scoped.get(p)),
          })),
        })),
        scopes: RECORD_SCOPES,
        templates: ROLE_TEMPLATES.map((t) => ({
          key: t.key,
          name: t.name,
          description: t.description,
          grants: Object.entries(t.grants === "*" ? {} : t.grants).map(([permission, scope]) => ({
            permission,
            scope: scoped.get(permission) ? scope : null,
          })),
        })),
      };
    });
  }

  async list(ctx: RequestContext): Promise<RoleView[]> {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("role:read");
      return listRoles(tx);
    });
  }

  async get(ctx: RequestContext, roleId: string): Promise<RoleView> {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("role:read");
      const role = (await listRoles(tx, roleId))[0];
      if (!role) throw notFound("Role");
      return role;
    });
  }

  async create(
    ctx: RequestContext,
    input: {
      key?: string;
      name: string;
      description: string;
      grants: RoleGrantInput[];
      template_key?: string | null;
    },
  ) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const caller = await loadGrants(tx, ctx.memberId);
      caller.require("role:manage");
      const grants = normalizeGrants(input.grants, await scopedMap(tx));
      assertWithinOwnAccess(caller, await isOwner(tx, ctx.memberId), grants);
      const id = newId();
      const key = input.key ?? (await uniqueKey(tx, input.name));
      if (LOCKED_ROLE_KEYS.has(key)) throw forbidden("This role key is reserved");
      await insertRole(tx, ctx, {
        id,
        key,
        name: input.name,
        description: input.description,
        template: input.template_key ?? null,
      });
      await replaceGrants(tx, ctx.orgId, id, grants);
      await writeAudit(tx, ctx, {
        action: "role.created",
        entityType: "role",
        entityId: id,
        changes: { key, name: input.name, template: input.template_key ?? null, grants },
      });
      return (await listRoles(tx, id))[0]!;
    });
  }

  /** Change a role in place: members holding it get the new access on their next request. */
  async update(
    ctx: RequestContext,
    roleId: string,
    patch: { name?: string; description?: string; grants?: RoleGrantInput[] },
  ) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const caller = await loadGrants(tx, ctx.memberId);
      caller.require("role:manage");
      const callerIsOwner = await isOwner(tx, ctx.memberId);
      const role = await editableRole(tx, roleId);
      const before = await roleGrants(tx, role.id);
      assertCanManageRole(caller, callerIsOwner, before, role.name);
      if (patch.name !== undefined || patch.description !== undefined) {
        try {
          await tx.query(
            "UPDATE roles SET name = coalesce($2, name), description = coalesce($3, description), updated_by = $4 WHERE id = $1",
            [role.id, patch.name ?? null, patch.description ?? null, ctx.userId],
          );
        } catch (err) {
          if (isUniqueViolation(err, "roles_name_unique"))
            throw conflict("A role with this name already exists");
          throw err;
        }
      }
      const changes: Record<string, unknown> = {};
      if (patch.name !== undefined && patch.name !== role.name)
        changes.name = { from: role.name, to: patch.name };
      if (patch.description !== undefined) changes.description = patch.description;
      if (patch.grants) {
        const grants = normalizeGrants(patch.grants, await scopedMap(tx));
        assertWithinOwnAccess(caller, callerIsOwner, grants);
        await replaceGrants(tx, ctx.orgId, role.id, grants);
        await tx.query("UPDATE roles SET updated_by = $2, updated_at = now() WHERE id = $1", [
          role.id,
          ctx.userId,
        ]);
        changes.permissions = diffGrants(before, grants);
      }
      await writeAudit(tx, ctx, { action: "role.updated", entityType: "role", entityId: role.id, changes });
      return (await listRoles(tx, role.id))[0]!;
    });
  }

  /** A copy of any role (locked ones included) as a new, editable role. */
  async duplicate(ctx: RequestContext, roleId: string, input: { name?: string; description?: string }) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const caller = await loadGrants(tx, ctx.memberId);
      caller.require("role:manage");
      const { rows } = await tx.query<{
        id: string;
        name: string;
        description: string;
        key: string;
        template_key: string | null;
      }>("SELECT id, name, description, key, template_key FROM roles WHERE id = $1", [roleId]);
      const source = rows[0];
      if (!source) throw notFound("Role");
      const grants = await roleGrants(tx, source.id);
      assertWithinOwnAccess(caller, await isOwner(tx, ctx.memberId), grants);
      const name = input.name ?? (await uniqueName(tx, `Copy of ${source.name}`));
      const id = newId();
      await insertRole(tx, ctx, {
        id,
        key: await uniqueKey(tx, name),
        name,
        description: input.description ?? source.description,
        template: source.template_key,
      });
      await replaceGrants(tx, ctx.orgId, id, grants);
      await writeAudit(tx, ctx, {
        action: "role.duplicated",
        entityType: "role",
        entityId: id,
        changes: { from_role_id: source.id, from: source.key, name },
      });
      return (await listRoles(tx, id))[0]!;
    });
  }

  /**
   * Deactivate (hide from role pickers) or reactivate a role. A role still held by anyone, or used
   * by an open invitation, cannot be deactivated: people are moved to another role first.
   */
  async setStatus(ctx: RequestContext, roleId: string, status: "active" | "inactive") {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const caller = await loadGrants(tx, ctx.memberId);
      caller.require("role:manage");
      const role = await editableRole(tx, roleId);
      assertCanManageRole(caller, await isOwner(tx, ctx.memberId), await roleGrants(tx, role.id), role.name);
      if (role.status === status) return (await listRoles(tx, role.id))[0]!;
      if (status === "inactive") await assertUnused(tx, role.id, "deactivating");
      await tx.query("UPDATE roles SET status = $2, updated_by = $3 WHERE id = $1", [
        role.id,
        status,
        ctx.userId,
      ]);
      await writeAudit(tx, ctx, {
        action: status === "inactive" ? "role.deactivated" : "role.reactivated",
        entityType: "role",
        entityId: role.id,
      });
      return (await listRoles(tx, role.id))[0]!;
    });
  }

  /**
   * Delete a role nobody has ever been invited with or holds. Roles with history are deactivated
   * instead, so the audit trail and old invitations keep pointing at a real role.
   */
  async remove(ctx: RequestContext, roleId: string) {
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const caller = await loadGrants(tx, ctx.memberId);
      caller.require("role:manage");
      const role = await editableRole(tx, roleId);
      assertCanManageRole(caller, await isOwner(tx, ctx.memberId), await roleGrants(tx, role.id), role.name);
      await assertUnused(tx, role.id, "deleting");
      const { rows: history } = await tx.query("SELECT 1 FROM invitations WHERE role_id = $1 LIMIT 1", [
        role.id,
      ]);
      if (history.length)
        throw conflict(
          "This role appears in past invitations, so it can't be deleted. Deactivate it instead.",
        );
      await tx.query("DELETE FROM role_permissions WHERE role_id = $1", [role.id]);
      await tx.query("DELETE FROM roles WHERE id = $1", [role.id]);
      await writeAudit(tx, ctx, {
        action: "role.deleted",
        entityType: "role",
        entityId: role.id,
        changes: { key: role.key, name: role.name },
      });
    });
  }
}

// ------------------------------------------------------------------ helpers

async function scopedMap(tx: Tx): Promise<Map<string, boolean>> {
  const { rows } = await tx.query<{ key: string; scoped: boolean }>("SELECT key, scoped FROM permissions");
  return new Map(rows.map((r) => [r.key, r.scoped]));
}

/**
 * Validate grants and complete them: unknown keys are rejected, scopes are dropped from unscoped
 * permissions (scoped ones default to "own"), and every action an action needs is added with at
 * least the same record access (editing team leads needs seeing team leads).
 */
export function normalizeGrants(input: RoleGrantInput[], scoped: Map<string, boolean>): GrantLike[] {
  const unknown = input.filter((g) => !scoped.has(g.permission)).map((g) => g.permission);
  if (unknown.length)
    throw validation(
      "Unknown permissions",
      unknown.map((p) => ({ field: "grants", code: "unknown_permission", message: p })),
    );
  const out = new Map<string, RecordScope | null>();
  const put = (permission: string, scope: RecordScope | null) => {
    if (!scoped.get(permission)) {
      out.set(permission, null);
      return;
    }
    const want = scope ?? "own";
    const held = out.get(permission);
    if (!held || SCOPE_RANK[want] > SCOPE_RANK[held]) out.set(permission, want);
  };
  for (const g of input) put(g.permission, g.scope ?? null);
  for (let changed = true; changed;) {
    changed = false;
    for (const [permission, scope] of [...out]) {
      for (const need of IMPLIED.get(permission) ?? []) {
        const before = out.get(need);
        put(need, scope);
        if (out.get(need) !== before) changed = true;
      }
    }
  }
  return [...out]
    .map(([permission, scope]) => ({ permission, scope }))
    .sort((a, b) => a.permission.localeCompare(b.permission));
}

function diffGrants(before: GrantLike[], after: GrantLike[]) {
  const b = new Map(before.map((g) => [g.permission, g.scope]));
  const a = new Map(after.map((g) => [g.permission, g.scope]));
  return {
    added: after.filter((g) => !b.has(g.permission)),
    removed: before.filter((g) => !a.has(g.permission)).map((g) => g.permission),
    scope_changed: after
      .filter((g) => b.has(g.permission) && b.get(g.permission) !== g.scope)
      .map((g) => ({ permission: g.permission, from: b.get(g.permission), to: g.scope })),
  };
}

/** A delegated admin cannot edit, deactivate or delete a role with access beyond their own. */
function assertCanManageRole(caller: Grants, callerIsOwner: boolean, grants: GrantLike[], name: string) {
  try {
    assertWithinOwnAccess(caller, callerIsOwner, grants);
  } catch {
    throw forbidden(`The role "${name}" has access you don't have, so you can't change it`);
  }
}

async function editableRole(tx: Tx, roleId: string) {
  const { rows } = await tx.query<{
    id: string;
    key: string;
    name: string;
    status: string;
    is_system: boolean;
  }>("SELECT id, key, name, status, is_system FROM roles WHERE id = $1 FOR UPDATE", [roleId]);
  if (!rows[0]) throw notFound("Role");
  if (rows[0].is_system)
    throw forbidden(
      `${rows[0].name} always has full access and can't be changed. Duplicate it to make a custom role.`,
    );
  return rows[0];
}

async function assertUnused(tx: Tx, roleId: string, doing: string) {
  const { rows } = await tx.query<{ members: string; invitations: string }>(
    `SELECT (SELECT count(*) FROM member_roles WHERE role_id = $1) AS members,
            (SELECT count(*) FROM invitations WHERE role_id = $1 AND accepted_at IS NULL AND revoked_at IS NULL) AS invitations`,
    [roleId],
  );
  const members = Number(rows[0]!.members);
  const invitations = Number(rows[0]!.invitations);
  if (members)
    throw conflict(
      `${members} ${members === 1 ? "person has" : "people have"} this role. Move them to another role before ${doing} it.`,
      [{ code: "role_in_use", message: String(members) }],
    );
  if (invitations)
    throw conflict(
      `${invitations} open ${invitations === 1 ? "invitation uses" : "invitations use"} this role. Revoke or resend ${
        invitations === 1 ? "it" : "them"
      } with another role first.`,
      [{ code: "role_in_invitations", message: String(invitations) }],
    );
}

async function insertRole(
  tx: Tx,
  ctx: RequestContext,
  r: { id: string; key: string; name: string; description: string; template: string | null },
) {
  try {
    await tx.query(
      `INSERT INTO roles (id, organization_id, key, name, description, template_key, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $7)`,
      [r.id, ctx.orgId, r.key, r.name, r.description, r.template, ctx.userId],
    );
  } catch (err) {
    if (isUniqueViolation(err, "roles_name_unique")) throw conflict("A role with this name already exists");
    if (isUniqueViolation(err)) throw conflict("A role with this key already exists");
    throw err;
  }
}

/** Internal key from the name: "Finance & Billing" -> "finance_billing", made unique. */
async function uniqueKey(tx: Tx, name: string): Promise<string> {
  let base = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
  if (base.length < 2 || LOCKED_ROLE_KEYS.has(base)) base = `role_${base}`.replace(/_+$/, "");
  const { rows } = await tx.query<{ key: string }>("SELECT key FROM roles WHERE key = $1 OR key LIKE $2", [
    base,
    `${base}\\_%`,
  ]);
  const taken = new Set(rows.map((r) => r.key));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}_${i}`)) return `${base}_${i}`;
}

async function uniqueName(tx: Tx, name: string): Promise<string> {
  const { rows } = await tx.query<{ name: string }>("SELECT lower(name) AS name FROM roles");
  const taken = new Set(rows.map((r) => r.name));
  if (!taken.has(name.toLowerCase())) return name;
  for (let i = 2; ; i++) if (!taken.has(`${name} ${i}`.toLowerCase())) return `${name} ${i}`;
}

async function roleGrants(tx: Tx, roleId: string): Promise<GrantLike[]> {
  const { rows } = await tx.query<GrantLike>(
    "SELECT permission_key AS permission, scope FROM role_permissions WHERE role_id = $1 ORDER BY permission_key",
    [roleId],
  );
  return rows;
}

async function replaceGrants(tx: Tx, orgId: string, roleId: string, grants: GrantLike[]) {
  await tx.query("DELETE FROM role_permissions WHERE role_id = $1", [roleId]);
  if (!grants.length) return;
  await tx.query(
    `INSERT INTO role_permissions (organization_id, role_id, permission_key, scope)
     SELECT $1, $2, k, s FROM unnest($3::text[], $4::text[]) AS t(k, s)`,
    [orgId, roleId, grants.map((g) => g.permission), grants.map((g) => g.scope)],
  );
}

async function listRoles(tx: Tx, onlyId?: string): Promise<RoleView[]> {
  const { rows } = await tx.query<RoleView>(
    `SELECT r.id, r.key, r.name, r.description, r.is_system, r.status, r.template_key, r.created_at, r.updated_at,
            (SELECT count(*)::int FROM member_roles mr WHERE mr.role_id = r.id) AS member_count,
            (SELECT count(*)::int FROM invitations i
              WHERE i.role_id = r.id AND i.accepted_at IS NULL AND i.revoked_at IS NULL) AS open_invitation_count,
            coalesce((SELECT json_agg(json_build_object('permission', rp.permission_key, 'scope', rp.scope) ORDER BY rp.permission_key)
                        FROM role_permissions rp WHERE rp.role_id = r.id), '[]') AS grants
       FROM roles r
      WHERE ($1::uuid IS NULL OR r.id = $1)
      ORDER BY r.is_system DESC, (r.status = 'active') DESC, r.name`,
    [onlyId ?? null],
  );
  return rows;
}
