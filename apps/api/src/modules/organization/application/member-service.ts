import type { Clock } from "../../../shared/clock.js";
import { HOUR } from "../../../shared/clock.js";
import { writeAudit } from "../../../shared/audit.js";
import type { RequestContext } from "../../../shared/context.js";
import { isUniqueViolation, withTenant, withoutTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, conflict, forbidden, notFound, validation } from "../../../shared/errors.js";
import { hashToken, newId, newToken } from "../../../shared/ids.js";
import { enqueueEvent } from "../../../shared/outbox.js";
import type { IdentityService } from "../../identity/index.js";
import { loadGrants } from "./authorization.js";

export interface MemberView {
  id: string;
  user_id: string;
  email: string;
  name: string;
  status: string;
  joined_at: Date;
  roles: { id: string; key: string; name: string }[];
}

export class MemberService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly identity: IdentityService,
    private readonly invitationTtlHours: number,
  ) {}

  async list(ctx: RequestContext): Promise<MemberView[]> {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("member:read");
      return listMembers(tx);
    });
  }

  /**
   * Invite someone by email. Returns the one-time token: until the notifications module sends
   * emails (Phase 4/6), the inviter shares the returned link themselves.
   */
  async invite(ctx: RequestContext, input: { email: string; role_id: string }) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      grants.require("member:invite");
      const role = await getRole(tx, input.role_id);
      if (role.key === "owner" && !(await isOwner(tx, ctx.memberId)))
        throw forbidden("Only an owner can invite another owner");

      const { rows: existing } = await tx.query(
        "SELECT 1 FROM organization_members m JOIN users u ON u.id = m.user_id WHERE u.email = $1",
        [input.email],
      );
      if (existing.length) throw conflict("This person is already a member of the organization");

      const token = newToken();
      const id = newId();
      const expiresAt = new Date(this.clock.now().getTime() + this.invitationTtlHours * HOUR);
      try {
        await tx.query(
          `INSERT INTO invitations (id, organization_id, email, role_id, token_hash, expires_at, created_by, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [id, ctx.orgId, input.email, role.id, hashToken(token), expiresAt, ctx.userId, this.clock.now()],
        );
      } catch (err) {
        if (isUniqueViolation(err, "invitations_one_open_per_email"))
          throw conflict("An invitation for this email is already open");
        throw err;
      }
      await writeAudit(tx, ctx, {
        action: "invitation.created",
        entityType: "invitation",
        entityId: id,
        changes: { email: input.email, role: role.key },
      });
      return { id, email: input.email, role_id: role.id, expires_at: expiresAt, token };
    });
  }

  async revokeInvitation(ctx: RequestContext, invitationId: string) {
    await withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("member:invite");
      const res = await tx.query(
        "UPDATE invitations SET revoked_at = $2 WHERE id = $1 AND accepted_at IS NULL AND revoked_at IS NULL",
        [invitationId, this.clock.now()],
      );
      if (res.rowCount === 0) throw notFound("Open invitation");
      await writeAudit(tx, ctx, {
        action: "invitation.revoked",
        entityType: "invitation",
        entityId: invitationId,
      });
    });
  }

  async listInvitations(ctx: RequestContext) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("member:read");
      const { rows } = await tx.query(
        `SELECT i.id, i.email, i.role_id, r.name AS role_name, i.expires_at, i.created_at
           FROM invitations i JOIN roles r ON r.id = i.role_id
          WHERE i.accepted_at IS NULL AND i.revoked_at IS NULL ORDER BY i.created_at DESC`,
      );
      return rows;
    });
  }

  /**
   * Accept an invitation. A signed-in user must use the invited email; otherwise a new account is
   * created from `newAccount`. Returns the organization id and, for new accounts, a session token.
   */
  async accept(
    input: {
      token: string;
      signedInUser: { userId: string; email: string } | null;
      newAccount?: { name: string; password: string };
    },
    client: { ip: string | null; userAgent: string | null; requestId: string },
  ): Promise<{ organizationId: string; memberId: string; userId: string; sessionToken: string | null }> {
    const invitation = await withoutTenant(this.db, async (tx) => {
      const { rows } = await tx.query("SELECT * FROM app_find_invitation($1)", [hashToken(input.token)]);
      return rows[0] as
        | {
            id: string;
            organization_id: string;
            email: string;
            expires_at: Date;
            accepted_at: Date | null;
            revoked_at: Date | null;
          }
        | undefined;
    });
    if (
      !invitation ||
      invitation.accepted_at ||
      invitation.revoked_at ||
      invitation.expires_at.getTime() <= this.clock.now().getTime()
    ) {
      throw new AppError("not_found", "This invitation is invalid or has expired");
    }
    if (input.signedInUser && input.signedInUser.email.toLowerCase() !== invitation.email.toLowerCase()) {
      throw forbidden("This invitation was sent to a different email address");
    }
    if (!input.signedInUser && !input.newAccount)
      throw validation("Provide a name and password to create your account");

    return withTenant(this.db, invitation.organization_id, async (tx) => {
      // Lock the invitation row so two concurrent accepts cannot both succeed.
      const { rows: inv } = await tx.query<{
        role_id: string;
        accepted_at: Date | null;
        revoked_at: Date | null;
      }>("SELECT role_id, accepted_at, revoked_at FROM invitations WHERE id = $1 FOR UPDATE", [
        invitation.id,
      ]);
      if (!inv[0] || inv[0].accepted_at || inv[0].revoked_at)
        throw new AppError("not_found", "This invitation is invalid or has expired");

      let userId: string;
      let sessionToken: string | null = null;
      if (input.signedInUser) {
        userId = input.signedInUser.userId;
      } else {
        userId = await this.identity.createUserInTx(tx, { email: invitation.email, ...input.newAccount! });
        sessionToken = (
          await this.identity.newSessionInTx(
            tx,
            userId,
            invitation.organization_id,
            client.ip,
            client.userAgent,
          )
        ).token;
      }
      const memberId = newId();
      try {
        await tx.query(
          "INSERT INTO organization_members (id, organization_id, user_id, created_by) VALUES ($1, $2, $3, $3)",
          [memberId, invitation.organization_id, userId],
        );
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict("You are already a member of this organization");
        throw err;
      }
      await tx.query("INSERT INTO member_roles (organization_id, member_id, role_id) VALUES ($1, $2, $3)", [
        invitation.organization_id,
        memberId,
        inv[0].role_id,
      ]);
      await tx.query("UPDATE invitations SET accepted_at = $2 WHERE id = $1", [
        invitation.id,
        this.clock.now(),
      ]);
      const ctx = {
        orgId: invitation.organization_id,
        userId,
        memberId,
        requestId: client.requestId,
        ip: client.ip,
        userAgent: client.userAgent,
      };
      await writeAudit(tx, ctx, {
        action: "member.joined",
        entityType: "member",
        entityId: memberId,
        changes: { invitation_id: invitation.id },
      });
      await enqueueEvent(tx, ctx, {
        type: "organization.member_added",
        subjectType: "member",
        subjectId: memberId,
        data: { organization_id: invitation.organization_id, user_id: userId, member_id: memberId },
      });
      return { organizationId: invitation.organization_id, memberId, userId, sessionToken };
    });
  }

  /** Change a member's roles and/or status, protecting the last active owner. */
  async update(
    ctx: RequestContext,
    memberId: string,
    patch: { status?: "active" | "disabled"; role_ids?: string[] },
  ) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("member:manage");
      const { rows } = await tx.query<{ id: string; status: string }>(
        "SELECT id, status FROM organization_members WHERE id = $1 FOR UPDATE",
        [memberId],
      );
      const member = rows[0];
      if (!member) throw notFound("Member");

      const callerIsOwner = await isOwner(tx, ctx.memberId);
      const targetIsOwner = await isOwner(tx, memberId);
      const changes: Record<string, unknown> = {};

      if (patch.role_ids) {
        if (patch.role_ids.length === 0) throw validation("A member needs at least one role");
        const roles = await Promise.all([...new Set(patch.role_ids)].map((id) => getRole(tx, id)));
        const grantsOwner = roles.some((r) => r.key === "owner");
        if ((grantsOwner || targetIsOwner) && !callerIsOwner)
          throw forbidden("Only an owner can change owner access");
        if (targetIsOwner && !grantsOwner) await assertAnotherActiveOwner(tx, memberId);
        await tx.query("DELETE FROM member_roles WHERE member_id = $1", [memberId]);
        for (const role of roles) {
          await tx.query(
            "INSERT INTO member_roles (organization_id, member_id, role_id) VALUES ($1, $2, $3)",
            [ctx.orgId, memberId, role.id],
          );
        }
        changes.roles = roles.map((r) => r.key);
      }
      if (patch.status && patch.status !== member.status) {
        if (memberId === ctx.memberId && patch.status === "disabled")
          throw validation("You cannot disable yourself");
        if (targetIsOwner && !callerIsOwner) throw forbidden("Only an owner can disable an owner");
        if (targetIsOwner && patch.status === "disabled") await assertAnotherActiveOwner(tx, memberId);
        await tx.query("UPDATE organization_members SET status = $2, updated_by = $3 WHERE id = $1", [
          memberId,
          patch.status,
          ctx.userId,
        ]);
        changes.status = { from: member.status, to: patch.status };
      }
      if (Object.keys(changes).length) {
        await writeAudit(tx, ctx, {
          action: "member.updated",
          entityType: "member",
          entityId: memberId,
          changes,
        });
      }
      const all = await listMembers(tx, memberId);
      return all[0]!;
    });
  }
}

async function listMembers(tx: Tx, onlyId?: string): Promise<MemberView[]> {
  const { rows } = await tx.query<MemberView>(
    `SELECT m.id, m.user_id, u.email, u.name, m.status, m.joined_at,
            coalesce(json_agg(json_build_object('id', r.id, 'key', r.key, 'name', r.name) ORDER BY r.name)
                     FILTER (WHERE r.id IS NOT NULL), '[]') AS roles
       FROM organization_members m
       JOIN users u ON u.id = m.user_id
       LEFT JOIN member_roles mr ON mr.member_id = m.id
       LEFT JOIN roles r ON r.id = mr.role_id
      WHERE ($1::uuid IS NULL OR m.id = $1)
      GROUP BY m.id, u.email, u.name
      ORDER BY u.name`,
    [onlyId ?? null],
  );
  return rows;
}

async function getRole(tx: Tx, roleId: string) {
  const { rows } = await tx.query<{ id: string; key: string }>("SELECT id, key FROM roles WHERE id = $1", [
    roleId,
  ]);
  if (!rows[0])
    throw validation("Unknown role", [
      { field: "role_id", code: "unknown_role", message: "Role does not exist" },
    ]);
  return rows[0];
}

export async function isOwner(tx: Tx, memberId: string): Promise<boolean> {
  const { rows } = await tx.query(
    "SELECT 1 FROM member_roles mr JOIN roles r ON r.id = mr.role_id WHERE mr.member_id = $1 AND r.key = 'owner'",
    [memberId],
  );
  return rows.length > 0;
}

async function assertAnotherActiveOwner(tx: Tx, exceptMemberId: string) {
  const { rows } = await tx.query(
    `SELECT 1 FROM member_roles mr JOIN roles r ON r.id = mr.role_id
       JOIN organization_members m ON m.id = mr.member_id
      WHERE r.key = 'owner' AND m.status = 'active' AND m.id <> $1 LIMIT 1`,
    [exceptMemberId],
  );
  if (!rows.length) throw conflict("The organization must keep at least one active owner");
}
