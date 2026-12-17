import type { Clock } from "../../../shared/clock.js";
import { HOUR } from "../../../shared/clock.js";
import { writeAudit } from "../../../shared/audit.js";
import type { RequestContext } from "../../../shared/context.js";
import { isUniqueViolation, withTenant, withoutTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, conflict, forbidden, notFound, validation } from "../../../shared/errors.js";
import { hashToken, newId, newToken } from "../../../shared/ids.js";
import { enqueueEvent } from "../../../shared/outbox.js";
import type { IdentityService } from "../../identity/index.js";
import {
  isSharedMailbox,
  isValidEmail,
  normalizeEmail,
  parseInvitationCsv,
  parsePastedEmails,
  type RawInvitee,
} from "../domain/invitation-input.js";
import {
  assertWithinOwnAccess,
  assignableRole,
  isOwner,
  loadGrants,
  type AssignableRole,
  type GrantLike,
} from "./authorization.js";
import { invitationEmail } from "./invitation-email.js";

export { isOwner } from "./authorization.js";

export interface MemberView {
  id: string;
  user_id: string;
  email: string;
  name: string;
  status: string;
  joined_at: Date;
  last_login_at: Date | null;
  roles: { id: string; key: string; name: string }[];
}

export interface InvitationOptions {
  ttlHours: number;
  webPublicUrl: string;
  /**
   * Also return each accept link to the inviter. Only for development and tests, where emails are
   * not delivered (EMAIL_TRANSPORT=none outside production). In production the link only ever
   * travels in the invitee's email, so nobody else can create the account in their name.
   */
  exposeLinks: boolean;
}

export type InvitationStatus = "pending" | "expired" | "accepted" | "revoked";

/** Most invitations accepted in one go (and rows in one preview). */
export const MAX_BATCH = 500;
/** A resend within this window is refused, so a double click cannot email someone twice. */
const RESEND_COOLDOWN_MS = 60_000;

export type PreviewStatus =
  | "ready"
  | "invalid"
  | "duplicate"
  | "already_member"
  | "deactivated_member"
  | "already_invited"
  | "expired_invitation";

export interface PreviewRow {
  row: number;
  email: string;
  name: string | null;
  role_id: string | null;
  role_name: string | null;
  status: PreviewStatus;
  /** Plain-language explanation of the status. */
  message: string | null;
  /** Non-blocking notes, e.g. "shared_mailbox". */
  warnings: string[];
  /** Why the role could not be used, if it could not. */
  role_issue: string | null;
  invitation_id: string | null;
}

const STATUS_SQL = `CASE WHEN i.accepted_at IS NOT NULL THEN 'accepted'
                         WHEN i.revoked_at IS NOT NULL THEN 'revoked'
                         WHEN i.expires_at <= $1 THEN 'expired'
                         ELSE 'pending' END`;

export class MemberService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly identity: IdentityService,
    private readonly options: InvitationOptions,
  ) {}

  // ------------------------------------------------------------------ members

  async list(ctx: RequestContext): Promise<MemberView[]> {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("member:read");
      return listMembers(tx);
    });
  }

  /** Users & Access: search, filter and page through members. */
  async directory(
    ctx: RequestContext,
    q: { search?: string; status?: "active" | "disabled"; role_id?: string; page: number; limit: number },
  ) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("member:read");
      const params: unknown[] = [];
      const where: string[] = ["TRUE"];
      if (q.search) {
        params.push(`%${q.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
        where.push(`(u.name ILIKE $${params.length} OR u.email::text ILIKE $${params.length})`);
      }
      if (q.status) {
        params.push(q.status);
        where.push(`m.status = $${params.length}`);
      }
      if (q.role_id) {
        params.push(q.role_id);
        where.push(
          `EXISTS (SELECT 1 FROM member_roles x WHERE x.member_id = m.id AND x.role_id = $${params.length})`,
        );
      }
      params.push(q.limit, (q.page - 1) * q.limit);
      const { rows } = await tx.query<MemberView & { total: string }>(
        `SELECT m.id, m.user_id, u.email, u.name, m.status, m.joined_at, u.last_login_at,
                coalesce((SELECT json_agg(json_build_object('id', r.id, 'key', r.key, 'name', r.name) ORDER BY r.name)
                            FROM member_roles mr JOIN roles r ON r.id = mr.role_id WHERE mr.member_id = m.id), '[]') AS roles,
                count(*) OVER () AS total
           FROM organization_members m JOIN users u ON u.id = m.user_id
          WHERE ${where.join(" AND ")}
          ORDER BY lower(u.name), m.id
          LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params,
      );
      const { rows: counts } = await tx.query<{ status: string; n: string }>(
        "SELECT status, count(*) AS n FROM organization_members GROUP BY status",
      );
      const count = (s: string) => Number(counts.find((c) => c.status === s)?.n ?? 0);
      return {
        items: rows.map(({ total: _total, ...r }) => r),
        total: Number(rows[0]?.total ?? 0),
        page: q.page,
        limit: q.limit,
        counts: { active: count("active"), disabled: count("disabled") },
      };
    });
  }

  /**
   * Change a member's roles and/or status. Protects the last active owner, stops people from
   * changing their own access, and applies the escalation guard: a non-owner can neither give nor
   * take away access they do not hold themselves.
   */
  async update(
    ctx: RequestContext,
    memberId: string,
    patch: { status?: "active" | "disabled"; role_ids?: string[] },
  ) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      grants.require("member:manage");
      const { rows } = await tx.query<{ id: string; status: string }>(
        "SELECT id, status FROM organization_members WHERE id = $1 FOR UPDATE",
        [memberId],
      );
      const member = rows[0];
      if (!member) throw notFound("Member");

      const callerIsOwner = await isOwner(tx, ctx.memberId);
      const targetIsOwner = await isOwner(tx, memberId);
      if (!callerIsOwner) {
        const { rows: held } = await tx.query<GrantLike>(
          `SELECT rp.permission_key AS permission, rp.scope FROM member_roles mr
             JOIN role_permissions rp ON rp.role_id = mr.role_id WHERE mr.member_id = $1`,
          [memberId],
        );
        try {
          assertWithinOwnAccess(grants, false, held);
        } catch {
          throw forbidden(
            "This person has access you don't have. Ask an owner or administrator to change it.",
          );
        }
      }
      const changes: Record<string, unknown> = {};

      if (patch.role_ids) {
        if (patch.role_ids.length === 0) throw validation("A member needs at least one role");
        if (memberId === ctx.memberId && !callerIsOwner)
          throw forbidden("You cannot change your own role. Ask another administrator.");
        const { rows: current } = await tx.query<{ role_id: string }>(
          "SELECT role_id FROM member_roles WHERE member_id = $1",
          [memberId],
        );
        const currentIds = new Set(current.map((r) => r.role_id));
        const roles: AssignableRole[] = [];
        for (const id of new Set(patch.role_ids)) {
          // Keeping a role the person already has is always allowed; adding one goes through the guard.
          if (currentIds.has(id)) {
            const { rows: r } = await tx.query<AssignableRole>(
              "SELECT id, key, name FROM roles WHERE id = $1",
              [id],
            );
            roles.push(r[0]!);
          } else roles.push(await assignableRole(tx, grants, callerIsOwner, id, "role_ids"));
        }
        const grantsOwner = roles.some((r) => r.key === "owner");
        if ((grantsOwner || targetIsOwner) && !callerIsOwner)
          throw forbidden("Only an owner can change owner access");
        if (targetIsOwner && !grantsOwner) await assertAnotherActiveOwner(tx, memberId);
        const before = await tx.query<{ key: string }>(
          "SELECT r.key FROM member_roles mr JOIN roles r ON r.id = mr.role_id WHERE mr.member_id = $1",
          [memberId],
        );
        await tx.query("DELETE FROM member_roles WHERE member_id = $1", [memberId]);
        for (const role of roles) {
          await tx.query(
            "INSERT INTO member_roles (organization_id, member_id, role_id) VALUES ($1, $2, $3)",
            [ctx.orgId, memberId, role.id],
          );
        }
        changes.roles = { from: before.rows.map((r) => r.key).sort(), to: roles.map((r) => r.key).sort() };
      }
      if (patch.status && patch.status !== member.status) {
        if (memberId === ctx.memberId && patch.status === "disabled")
          throw validation("You cannot deactivate yourself");
        if (targetIsOwner && !callerIsOwner) throw forbidden("Only an owner can deactivate an owner");
        if (targetIsOwner && patch.status === "disabled") await assertAnotherActiveOwner(tx, memberId);
        await tx.query("UPDATE organization_members SET status = $2, updated_by = $3 WHERE id = $1", [
          memberId,
          patch.status,
          ctx.userId,
        ]);
        changes.status = { from: member.status, to: patch.status };
      }
      if (Object.keys(changes).length) {
        const action =
          changes.status && !changes.roles
            ? patch.status === "disabled"
              ? "member.deactivated"
              : "member.reactivated"
            : "member.updated";
        await writeAudit(tx, ctx, { action, entityType: "member", entityId: memberId, changes });
      }
      return (await listMembers(tx, memberId))[0]!;
    });
  }

  // ------------------------------------------------------------------ invitations: preview

  /**
   * Check a list of people before inviting them: invalid addresses, repeats within the list,
   * existing members, open invitations, roles, and shared mailboxes. Nothing is written.
   */
  async previewInvitations(
    ctx: RequestContext,
    input: {
      text?: string;
      csv?: string;
      entries?: { email: string; name?: string | null; role_id?: string | null }[];
      default_role_id?: string | null;
    },
  ): Promise<{ rows: PreviewRow[]; summary: Record<string, number> }> {
    const raw: RawInvitee[] = [];
    if (input.entries)
      input.entries.forEach((e, i) =>
        raw.push({
          row: i + 1,
          email: normalizeEmail(e.email),
          name: e.name?.trim() || null,
          role: e.role_id ?? null,
        }),
      );
    else if (input.csv !== undefined) raw.push(...parseInvitationCsv(input.csv));
    else raw.push(...parsePastedEmails(input.text ?? ""));
    if (raw.length > MAX_BATCH)
      throw validation(`Invite at most ${MAX_BATCH} people at a time`, [
        { field: "entries", code: "too_many", message: `Split the list into groups of ${MAX_BATCH}` },
      ]);

    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      grants.require("member:invite");
      const callerIsOwner = await isOwner(tx, ctx.memberId);
      const now = this.clock.now();

      const { rows: roles } = await tx.query<{ id: string; name: string }>(
        "SELECT id, name FROM roles WHERE status = 'active'",
      );
      const roleCheck = new Map<string, { role: AssignableRole | null; issue: string | null }>();
      const checkRole = async (id: string) => {
        if (!roleCheck.has(id)) {
          try {
            roleCheck.set(id, { role: await assignableRole(tx, grants, callerIsOwner, id), issue: null });
          } catch (err) {
            roleCheck.set(id, {
              role: null,
              issue: err instanceof AppError ? err.message : "Role not available",
            });
          }
        }
        return roleCheck.get(id)!;
      };

      const emails = [...new Set(raw.map((r) => r.email).filter(isValidEmail))];
      const { rows: members } = await tx.query<{ email: string; status: string }>(
        `SELECT lower(u.email::text) AS email, m.status FROM organization_members m JOIN users u ON u.id = m.user_id
          WHERE lower(u.email::text) = ANY($1::text[])`,
        [emails],
      );
      const { rows: open } = await tx.query<{ id: string; email: string; expires_at: Date }>(
        `SELECT id, lower(email::text) AS email, expires_at FROM invitations
          WHERE accepted_at IS NULL AND revoked_at IS NULL AND lower(email::text) = ANY($1::text[])`,
        [emails],
      );

      const seen = new Set<string>();
      const out: PreviewRow[] = [];
      for (const r of raw) {
        const row: PreviewRow = {
          row: r.row,
          email: r.email,
          name: r.name,
          role_id: null,
          role_name: null,
          status: "ready",
          message: null,
          warnings: [],
          role_issue: null,
          invitation_id: null,
        };
        // Role: per-row (entries: id, CSV: name), else the default.
        const wanted = input.entries
          ? (r.role ?? input.default_role_id ?? null)
          : r.role
            ? (roles.find((x) => x.name.toLowerCase() === r.role!.toLowerCase())?.id ?? `name:${r.role}`)
            : (input.default_role_id ?? null);
        if (wanted?.startsWith("name:")) row.role_issue = `No active role is called "${wanted.slice(5)}"`;
        else if (wanted) {
          const c = await checkRole(wanted);
          row.role_id = c.role?.id ?? null;
          row.role_name = c.role?.name ?? null;
          row.role_issue = c.issue;
        }

        const member = members.find((m) => m.email === r.email);
        const invitation = open.find((i) => i.email === r.email);
        if (!r.email || !isValidEmail(r.email)) {
          row.status = "invalid";
          row.message = r.email ? "This is not a valid email address" : "Email address is missing";
        } else if (seen.has(r.email)) {
          row.status = "duplicate";
          row.message = "Already in this list";
        } else if (member) {
          row.status = member.status === "active" ? "already_member" : "deactivated_member";
          row.message =
            member.status === "active"
              ? "Already a member of this organization"
              : "Already a member, but deactivated. Reactivate them on the Active users tab instead.";
        } else if (invitation) {
          row.invitation_id = invitation.id;
          if (invitation.expires_at.getTime() <= now.getTime()) {
            row.status = "expired_invitation";
            row.message = "Their earlier invitation expired. A new one will be sent.";
          } else {
            row.status = "already_invited";
            row.message = "Already invited and the invitation is still open";
          }
        }
        if (row.status !== "invalid") seen.add(r.email);
        if (row.status !== "invalid" && isSharedMailbox(r.email)) row.warnings.push("shared_mailbox");
        out.push(row);
      }
      const n = (s: PreviewStatus) => out.filter((r) => r.status === s).length;
      return {
        rows: out,
        summary: {
          total: out.length,
          ready: n("ready") + n("expired_invitation"),
          invalid: n("invalid"),
          duplicate: n("duplicate"),
          existing: n("already_member") + n("deactivated_member"),
          already_invited: n("already_invited"),
          shared_mailbox: out.filter((r) => r.warnings.includes("shared_mailbox")).length,
          missing_role: out.filter((r) => !r.role_id).length,
        },
      };
    });
  }

  // ------------------------------------------------------------------ invitations: send

  /** Invite one person. Same rules as a batch of one; an open invitation is a conflict. */
  async invite(ctx: RequestContext, input: { email: string; role_id: string; name?: string | null }) {
    const result = await this.inviteMany(ctx, { invitations: [input] }, { strict: true });
    const r = result.results[0]!;
    return {
      id: r.invitation_id!,
      email: r.email,
      role_id: input.role_id,
      expires_at: r.expires_at!,
      token: r.token ?? null,
    };
  }

  /**
   * Invite many people at once, each with their own role, invitation, token and email. People who
   * are already members are skipped; open invitations are skipped unless `resend_existing`;
   * expired ones get a fresh invitation. All-or-nothing: one transaction.
   */
  async inviteMany(
    ctx: RequestContext,
    input: {
      invitations: { email: string; role_id: string; name?: string | null }[];
      personal_message?: string | null;
      resend_existing?: boolean;
    },
    opts: { strict?: boolean } = {},
  ) {
    if (input.invitations.length === 0) throw validation("Add at least one person to invite");
    if (input.invitations.length > MAX_BATCH)
      throw validation(`Invite at most ${MAX_BATCH} people at a time`);
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      grants.require("member:invite");
      const callerIsOwner = await isOwner(tx, ctx.memberId);
      const now = this.clock.now();
      const expiresAt = new Date(now.getTime() + this.options.ttlHours * HOUR);
      const batchId = newId();
      const sender = await senderInfo(tx, ctx.userId);

      const roles = new Map<string, AssignableRole>();
      const results: {
        email: string;
        status: "sent" | "resent" | "skipped";
        reason?: string;
        invitation_id?: string;
        expires_at?: Date;
        token?: string;
        accept_url?: string;
      }[] = [];
      const seen = new Set<string>();

      for (const [i, entry] of input.invitations.entries()) {
        const email = normalizeEmail(entry.email);
        if (!isValidEmail(email))
          throw validation("Some email addresses are not valid", [
            {
              field: `invitations.${i}.email`,
              code: "invalid_email",
              message: `${entry.email} is not a valid email address`,
            },
          ]);
        if (seen.has(email)) {
          results.push({ email, status: "skipped", reason: "duplicate" });
          continue;
        }
        seen.add(email);
        if (!roles.has(entry.role_id))
          roles.set(
            entry.role_id,
            await assignableRole(tx, grants, callerIsOwner, entry.role_id, `invitations.${i}.role_id`),
          );
        const role = roles.get(entry.role_id)!;

        const { rows: existing } = await tx.query(
          "SELECT 1 FROM organization_members m JOIN users u ON u.id = m.user_id WHERE lower(u.email::text) = $1",
          [email],
        );
        if (existing.length) {
          if (opts.strict) throw conflict("This person is already a member of the organization");
          results.push({ email, status: "skipped", reason: "already_member" });
          continue;
        }
        const { rows: open } = await tx.query<{ id: string; expires_at: Date }>(
          `SELECT id, expires_at FROM invitations
            WHERE lower(email::text) = $1 AND accepted_at IS NULL AND revoked_at IS NULL FOR UPDATE`,
          [email],
        );
        const token = newToken();
        const name = entry.name?.trim() || null;
        let id: string;
        let status: "sent" | "resent";
        if (open[0]) {
          const expired = open[0].expires_at.getTime() <= now.getTime();
          if (!expired && !input.resend_existing) {
            if (opts.strict) throw conflict("An invitation for this email is already open");
            results.push({ email, status: "skipped", reason: "already_invited", invitation_id: open[0].id });
            continue;
          }
          id = open[0].id;
          status = "resent";
          // A fresh token: the link in any earlier email stops working.
          await tx.query(
            `UPDATE invitations SET token_hash = $2, expires_at = $3, role_id = $4, name = coalesce($5, name),
                    send_count = send_count + 1, last_sent_at = $6, batch_id = $7, personal_message = $8
              WHERE id = $1`,
            [id, hashToken(token), expiresAt, role.id, name, now, batchId, input.personal_message ?? null],
          );
        } else {
          id = newId();
          status = "sent";
          try {
            await tx.query(
              `INSERT INTO invitations (id, organization_id, email, name, role_id, token_hash, expires_at, created_by,
                                        created_at, last_sent_at, batch_id, personal_message)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9, $10, $11)`,
              [
                id,
                ctx.orgId,
                email,
                name,
                role.id,
                hashToken(token),
                expiresAt,
                ctx.userId,
                now,
                batchId,
                input.personal_message ?? null,
              ],
            );
          } catch (err) {
            if (isUniqueViolation(err, "invitations_one_open_per_email"))
              throw conflict("An invitation for this email is already open");
            throw err;
          }
        }
        await this.queueInvitationEmail(tx, ctx, {
          invitationId: id,
          email,
          name,
          roleName: role.name,
          token,
          expiresAt,
          sender,
          personalMessage: input.personal_message ?? null,
          reminder: false,
        });
        await writeAudit(tx, ctx, {
          action: status === "sent" ? "invitation.created" : "invitation.resent",
          entityType: "invitation",
          entityId: id,
          changes: { email, role: role.key, batch_id: batchId },
        });
        results.push({
          email,
          status,
          invitation_id: id,
          expires_at: expiresAt,
          ...(this.options.exposeLinks ? { token, accept_url: this.acceptUrl(token) } : {}),
        });
      }
      const sent = results.filter((r) => r.status !== "skipped").length;
      if (sent > 1)
        await writeAudit(tx, ctx, {
          action: "invitation.batch_sent",
          entityType: "invitation_batch",
          entityId: batchId,
          changes: { sent, skipped: results.length - sent },
        });
      return { batch_id: batchId, sent, skipped: results.length - sent, results };
    });
  }

  /** Send an open invitation again with a new link (the old link stops working) and a new expiry. */
  async resend(ctx: RequestContext, invitationId: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      grants.require("member:invite");
      const callerIsOwner = await isOwner(tx, ctx.memberId);
      const { rows } = await tx.query<{
        id: string;
        email: string;
        name: string | null;
        role_id: string;
        last_sent_at: Date;
        personal_message: string | null;
      }>(
        `SELECT id, lower(email::text) AS email, name, role_id, last_sent_at, personal_message FROM invitations
          WHERE id = $1 AND accepted_at IS NULL AND revoked_at IS NULL FOR UPDATE`,
        [invitationId],
      );
      const inv = rows[0];
      if (!inv) throw notFound("Open invitation");
      const now = this.clock.now();
      if (now.getTime() - inv.last_sent_at.getTime() < RESEND_COOLDOWN_MS)
        throw conflict("This invitation was sent less than a minute ago");
      const role = await assignableRole(tx, grants, callerIsOwner, inv.role_id);
      const { rows: member } = await tx.query(
        "SELECT 1 FROM organization_members m JOIN users u ON u.id = m.user_id WHERE lower(u.email::text) = $1",
        [inv.email],
      );
      if (member.length) throw conflict("This person is already a member of the organization");
      const token = newToken();
      const expiresAt = new Date(now.getTime() + this.options.ttlHours * HOUR);
      await tx.query(
        `UPDATE invitations SET token_hash = $2, expires_at = $3, send_count = send_count + 1, last_sent_at = $4
          WHERE id = $1`,
        [inv.id, hashToken(token), expiresAt, now],
      );
      await this.queueInvitationEmail(tx, ctx, {
        invitationId: inv.id,
        email: inv.email,
        name: inv.name,
        roleName: role.name,
        token,
        expiresAt,
        sender: await senderInfo(tx, ctx.userId),
        personalMessage: inv.personal_message,
        reminder: true,
      });
      await writeAudit(tx, ctx, {
        action: "invitation.resent",
        entityType: "invitation",
        entityId: inv.id,
        changes: { email: inv.email },
      });
      return {
        id: inv.id,
        email: inv.email,
        expires_at: expiresAt,
        ...(this.options.exposeLinks ? { accept_url: this.acceptUrl(token) } : {}),
      };
    });
  }

  async revokeInvitation(ctx: RequestContext, invitationId: string) {
    await withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("member:invite");
      const res = await tx.query(
        "UPDATE invitations SET revoked_at = $2, revoked_by = $3 WHERE id = $1 AND accepted_at IS NULL AND revoked_at IS NULL",
        [invitationId, this.clock.now(), ctx.userId || null],
      );
      if (res.rowCount === 0) throw notFound("Open invitation");
      await writeAudit(tx, ctx, {
        action: "invitation.revoked",
        entityType: "invitation",
        entityId: invitationId,
      });
    });
  }

  /**
   * Invitations with their status. `open` (the default, as before) = not accepted and not revoked,
   * including expired ones; `all` = the full history.
   */
  async listInvitations(
    ctx: RequestContext,
    q: { status?: "open" | "all" | InvitationStatus; search?: string } = {},
  ) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("member:read");
      const now = this.clock.now();
      const params: unknown[] = [now];
      const where: string[] = ["TRUE"];
      const status = q.status ?? "open";
      if (status === "open") where.push("i.accepted_at IS NULL AND i.revoked_at IS NULL");
      else if (status !== "all") {
        params.push(status);
        where.push(`${STATUS_SQL} = $${params.length}`);
      }
      if (q.search) {
        params.push(`%${q.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
        where.push(`(i.email::text ILIKE $${params.length} OR i.name ILIKE $${params.length})`);
      }
      const { rows } = await tx.query(
        `SELECT i.id, i.email, i.name, i.role_id, r.name AS role_name, i.expires_at, i.created_at,
                i.last_sent_at, i.send_count, i.accepted_at, i.revoked_at, i.batch_id,
                ${STATUS_SQL} AS status, u.name AS invited_by_name, au.name AS accepted_by_name
           FROM invitations i
           JOIN roles r ON r.id = i.role_id
           JOIN users u ON u.id = i.created_by
           LEFT JOIN organization_members am ON am.id = i.accepted_member_id
           LEFT JOIN users au ON au.id = am.user_id
          WHERE ${where.join(" AND ")}
          ORDER BY i.created_at DESC, i.id DESC
          LIMIT 1000`,
        params,
      );
      return rows;
    });
  }

  // ------------------------------------------------------------------ invitations: the invitee

  /** What the invitee sees before accepting. Only the holder of the link can ask. */
  async inspect(token: string) {
    const invitation = await findInvitation(this.db, token);
    if (!invitation) throw new AppError("not_found", "This invitation link is not valid");
    return withTenant(this.db, invitation.organization_id, async (tx) => {
      const { rows } = await tx.query<{
        organization_name: string;
        email: string;
        name: string | null;
        role_name: string;
        invited_by_name: string;
        expires_at: Date;
        accepted_at: Date | null;
        revoked_at: Date | null;
      }>(
        `SELECT o.display_name AS organization_name, i.email, i.name, r.name AS role_name,
                u.name AS invited_by_name, i.expires_at, i.accepted_at, i.revoked_at
           FROM invitations i JOIN organizations o ON o.id = i.organization_id
           JOIN roles r ON r.id = i.role_id JOIN users u ON u.id = i.created_by
          WHERE i.id = $1`,
        [invitation.id],
      );
      const r = rows[0]!;
      const { rows: account } = await tx.query("SELECT 1 FROM users WHERE email = $1", [r.email]);
      const status: InvitationStatus = r.accepted_at
        ? "accepted"
        : r.revoked_at
          ? "revoked"
          : r.expires_at.getTime() <= this.clock.now().getTime()
            ? "expired"
            : "pending";
      return {
        status,
        organization_name: r.organization_name,
        email: r.email,
        name: r.name,
        role_name: r.role_name,
        invited_by_name: r.invited_by_name,
        expires_at: r.expires_at,
        account_exists: account.length > 0,
      };
    });
  }

  /**
   * Accept an invitation. A signed-in user must use the invited email; otherwise a new account is
   * created from `newAccount`. Opening the emailed link proves the address, so the account's email
   * counts as verified. The invitation can be used once. Returns the organization id and, for new
   * accounts, a session token.
   */
  async accept(
    input: {
      token: string;
      signedInUser: { userId: string; email: string } | null;
      newAccount?: { name: string; password: string };
    },
    client: { ip: string | null; userAgent: string | null; requestId: string },
  ): Promise<{ organizationId: string; memberId: string; userId: string; sessionToken: string | null }> {
    const invitation = await findInvitation(this.db, input.token);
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
        token_hash: Buffer;
      }>("SELECT role_id, accepted_at, revoked_at, token_hash FROM invitations WHERE id = $1 FOR UPDATE", [
        invitation.id,
      ]);
      // token_hash is compared again: a resend between lookup and lock replaces the token.
      if (
        !inv[0] ||
        inv[0].accepted_at ||
        inv[0].revoked_at ||
        !inv[0].token_hash.equals(hashToken(input.token))
      )
        throw new AppError("not_found", "This invitation is invalid or has expired");
      const { rows: role } = await tx.query<{ status: string }>("SELECT status FROM roles WHERE id = $1", [
        inv[0].role_id,
      ]);
      if (role[0]?.status !== "active")
        throw conflict("The role in this invitation is no longer available. Ask for a new invitation.");

      let userId: string;
      let sessionToken: string | null = null;
      const now = this.clock.now();
      if (input.signedInUser) {
        userId = input.signedInUser.userId;
        await tx.query("UPDATE users SET email_verified_at = coalesce(email_verified_at, $2) WHERE id = $1", [
          userId,
          now,
        ]);
      } else {
        userId = await this.identity.createUserInTx(tx, { email: invitation.email, ...input.newAccount! });
        await tx.query("UPDATE users SET last_login_at = $2 WHERE id = $1", [userId, now]);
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
      await tx.query("UPDATE invitations SET accepted_at = $2, accepted_member_id = $3 WHERE id = $1", [
        invitation.id,
        now,
        memberId,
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

  // ------------------------------------------------------------------ helpers

  private acceptUrl(token: string) {
    return `${this.options.webPublicUrl.replace(/\/$/, "")}/invite/${token}`;
  }

  private async queueInvitationEmail(
    tx: Tx,
    ctx: RequestContext,
    m: {
      invitationId: string;
      email: string;
      name: string | null;
      roleName: string;
      token: string;
      expiresAt: Date;
      sender: Sender;
      personalMessage: string | null;
      reminder: boolean;
    },
  ) {
    const mail = invitationEmail({
      organizationName: m.sender.organizationName,
      inviterName: m.sender.name,
      inviteeName: m.name,
      roleName: m.roleName,
      acceptUrl: this.acceptUrl(m.token),
      expiresAt: m.expiresAt,
      timezone: m.sender.timezone,
      personalMessage: m.personalMessage,
      reminder: m.reminder,
    });
    await tx.query(
      `INSERT INTO email_messages (id, organization_id, to_addresses, reply_to, subject, body_text, body_html,
                                   related_type, related_id, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'invitation', $8, $9)`,
      [
        newId(),
        ctx.orgId,
        [m.email],
        m.sender.email,
        mail.subject,
        mail.text,
        mail.html,
        m.invitationId,
        ctx.userId || null,
      ],
    );
  }
}

interface Sender {
  name: string;
  email: string | null;
  organizationName: string;
  timezone: string;
}

async function senderInfo(tx: Tx, userId: string): Promise<Sender> {
  const { rows } = await tx.query<{ display_name: string; timezone: string }>(
    "SELECT display_name, timezone FROM organizations WHERE id = app_current_org()",
  );
  const { rows: u } = await tx.query<{ name: string; email: string }>(
    "SELECT name, email FROM users WHERE id = $1",
    [userId || null],
  );
  return {
    name: u[0]?.name ?? rows[0]!.display_name,
    email: u[0]?.email ?? null,
    organizationName: rows[0]!.display_name,
    timezone: rows[0]!.timezone,
  };
}

async function findInvitation(db: Db, token: string) {
  return withoutTenant(db, async (tx) => {
    const { rows } = await tx.query("SELECT * FROM app_find_invitation($1)", [hashToken(token)]);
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
}

async function listMembers(tx: Tx, onlyId?: string): Promise<MemberView[]> {
  const { rows } = await tx.query<MemberView>(
    `SELECT m.id, m.user_id, u.email, u.name, m.status, m.joined_at, u.last_login_at,
            coalesce(json_agg(json_build_object('id', r.id, 'key', r.key, 'name', r.name) ORDER BY r.name)
                     FILTER (WHERE r.id IS NOT NULL), '[]') AS roles
       FROM organization_members m
       JOIN users u ON u.id = m.user_id
       LEFT JOIN member_roles mr ON mr.member_id = m.id
       LEFT JOIN roles r ON r.id = mr.role_id
      WHERE ($1::uuid IS NULL OR m.id = $1)
      GROUP BY m.id, u.email, u.name, u.last_login_at
      ORDER BY u.name`,
    [onlyId ?? null],
  );
  return rows;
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
