import { writeAudit } from "../../../shared/audit.js";
import type { RequestContext } from "../../../shared/context.js";
import { isUniqueViolation, withTenant, type Db, type Tx } from "../../../shared/db.js";
import { conflict, forbidden, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import type { RecordScope } from "../domain/default-roles.js";
import { loadGrants } from "./authorization.js";

export interface RoleGrantInput {
  permission: string;
  scope?: RecordScope;
}

export class RoleService {
  constructor(private readonly db: Db) {}

  async permissionCatalogue(ctx: RequestContext) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("role:read");
      return (await tx.query("SELECT key, description, scoped FROM permissions ORDER BY key")).rows;
    });
  }

  async list(ctx: RequestContext) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("role:read");
      return listRoles(tx);
    });
  }

  async create(
    ctx: RequestContext,
    input: { key: string; name: string; description: string; grants: RoleGrantInput[] },
  ) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("role:manage");
      const id = newId();
      try {
        await tx.query(
          "INSERT INTO roles (id, organization_id, key, name, description, created_by) VALUES ($1, $2, $3, $4, $5, $6)",
          [id, ctx.orgId, input.key, input.name, input.description, ctx.userId],
        );
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict("A role with this key already exists");
        throw err;
      }
      await replaceGrants(tx, ctx.orgId, id, input.grants);
      await writeAudit(tx, ctx, {
        action: "role.created",
        entityType: "role",
        entityId: id,
        changes: { key: input.key, grants: input.grants },
      });
      return (await listRoles(tx, id))[0];
    });
  }

  async update(
    ctx: RequestContext,
    roleId: string,
    patch: { name?: string; description?: string; grants?: RoleGrantInput[] },
  ) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("role:manage");
      const role = await customRole(tx, roleId);
      if (patch.name !== undefined || patch.description !== undefined) {
        await tx.query(
          "UPDATE roles SET name = coalesce($2, name), description = coalesce($3, description), updated_by = $4 WHERE id = $1",
          [role.id, patch.name ?? null, patch.description ?? null, ctx.userId],
        );
      }
      if (patch.grants) await replaceGrants(tx, ctx.orgId, role.id, patch.grants);
      await writeAudit(tx, ctx, {
        action: "role.updated",
        entityType: "role",
        entityId: role.id,
        changes: { ...patch },
      });
      return (await listRoles(tx, role.id))[0];
    });
  }

  async remove(ctx: RequestContext, roleId: string) {
    await withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("role:manage");
      const role = await customRole(tx, roleId);
      const { rows } = await tx.query("SELECT 1 FROM member_roles WHERE role_id = $1 LIMIT 1", [role.id]);
      if (rows.length) throw conflict("Reassign members before deleting this role");
      const { rows: inv } = await tx.query(
        "SELECT 1 FROM invitations WHERE role_id = $1 AND accepted_at IS NULL AND revoked_at IS NULL LIMIT 1",
        [role.id],
      );
      if (inv.length) throw conflict("Revoke open invitations for this role first");
      await tx.query("DELETE FROM role_permissions WHERE role_id = $1", [role.id]);
      // Roles referenced by historical invitations are kept; only unreferenced roles are deleted.
      await tx.query(
        "DELETE FROM roles WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM invitations WHERE role_id = $1)",
        [role.id],
      );
      await writeAudit(tx, ctx, { action: "role.deleted", entityType: "role", entityId: role.id });
    });
  }
}

async function customRole(tx: Tx, roleId: string) {
  const { rows } = await tx.query<{ id: string; is_system: boolean }>(
    "SELECT id, is_system FROM roles WHERE id = $1 FOR UPDATE",
    [roleId],
  );
  if (!rows[0]) throw notFound("Role");
  if (rows[0].is_system) throw forbidden("System roles cannot be changed; create a custom role instead");
  return rows[0];
}

async function replaceGrants(tx: Tx, orgId: string, roleId: string, grants: RoleGrantInput[]) {
  const { rows: catalogue } = await tx.query<{ key: string; scoped: boolean }>(
    "SELECT key, scoped FROM permissions",
  );
  const byKey = new Map(catalogue.map((p) => [p.key, p]));
  const unknown = grants.filter((g) => !byKey.has(g.permission)).map((g) => g.permission);
  if (unknown.length) {
    throw validation(
      "Unknown permissions",
      unknown.map((p) => ({ field: "grants", code: "unknown_permission", message: p })),
    );
  }
  await tx.query("DELETE FROM role_permissions WHERE role_id = $1", [roleId]);
  for (const g of grants) {
    const scoped = byKey.get(g.permission)!.scoped;
    await tx.query(
      "INSERT INTO role_permissions (organization_id, role_id, permission_key, scope) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING",
      [orgId, roleId, g.permission, scoped ? (g.scope ?? "own") : null],
    );
  }
}

async function listRoles(tx: Tx, onlyId?: string) {
  const { rows } = await tx.query(
    `SELECT r.id, r.key, r.name, r.description, r.is_system,
            coalesce(json_agg(json_build_object('permission', rp.permission_key, 'scope', rp.scope) ORDER BY rp.permission_key)
                     FILTER (WHERE rp.permission_key IS NOT NULL), '[]') AS grants
       FROM roles r LEFT JOIN role_permissions rp ON rp.role_id = r.id
      WHERE ($1::uuid IS NULL OR r.id = $1)
      GROUP BY r.id ORDER BY r.is_system DESC, r.name`,
    [onlyId ?? null],
  );
  return rows;
}
