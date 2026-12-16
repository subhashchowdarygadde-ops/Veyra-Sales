import type { Clock } from "../../../shared/clock.js";
import { writeAudit } from "../../../shared/audit.js";
import { actorUserId, type RequestContext } from "../../../shared/context.js";
import { withTenant, withoutTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, notFound, validation } from "../../../shared/errors.js";
import { hashToken, newId, newToken } from "../../../shared/ids.js";
import { orgDisplayName, queueEmail } from "../../billing/index.js";
import { loadGrants, visibleOwnerIds } from "../../organization/index.js";

/**
 * Customer portal access and sign-in (ADR-0009).
 *
 * A seller gives a customer contact access. The contact signs in with a one-time link emailed to
 * the contact's address: no password is ever set or stored. A link is used once and expires
 * (invitation 7 days, sign-in 15 minutes). Signing in starts a portal session, separate from staff
 * sessions, that ends after 12 hours, after 60 minutes without use, on sign-out, or when the
 * seller revokes the access. Only SHA-256 hashes of link and session tokens are stored.
 */
export const INVITE_LINK_DAYS = 7;
export const SIGN_IN_LINK_MINUTES = 15;
export const PORTAL_SESSION_HOURS = 12;
export const PORTAL_IDLE_MINUTES = 60;
/** Sign-in links per access in 15 minutes, beyond which requests are silently dropped. */
const LINKS_PER_WINDOW = 3;

/** The signed-in portal customer, resolved for every portal request. */
export interface PortalPrincipal {
  orgId: string;
  accessId: string;
  sessionId: string;
  companyId: string;
  contactId: string;
  contactName: string;
  email: string;
}

export interface PortalClient {
  requestId: string;
  ip: string | null;
  userAgent: string | null;
}

/** Audit context for something the portal customer did. */
export function portalContext(p: Pick<PortalPrincipal, "orgId">, client: PortalClient) {
  return {
    orgId: p.orgId,
    userId: "",
    memberId: null,
    actorType: "portal_customer" as const,
    requestId: client.requestId,
    ip: client.ip,
    userAgent: client.userAgent,
  };
}

const ACCESS_COLUMNS = `a.id, a.company_id, a.contact_id, a.status, a.invited_at, a.last_invited_at, a.last_sign_in_at,
  a.revoked_at, c.first_name, c.last_name, c.email, co.name AS company_name,
  (SELECT u.name FROM users u WHERE u.id = a.invited_by) AS invited_by_name`;
const ACCESS_FROM =
  "portal_access a JOIN contacts c ON c.id = a.contact_id JOIN companies co ON co.id = a.company_id";

const fullName = (first: string, last: string | null) => [first, last].filter(Boolean).join(" ");

export class PortalAuthService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly webPublicUrl: string,
  ) {}

  // ------------------------------------------------------------------ seller side
  /** Who can grant or end access: someone who can edit contacts, read receivables and see the customer. */
  private async manageable(tx: Tx, ctx: RequestContext, companyId: string) {
    const grants = await loadGrants(tx, ctx.memberId);
    grants.require("receivable:read");
    grants.require("contact:write");
    const owners = await visibleOwnerIds(tx, ctx.memberId, grants.require("company:read"));
    const { rows } = await tx.query<{ owner_member_id: string }>(
      "SELECT owner_member_id FROM companies WHERE id = $1",
      [companyId],
    );
    if (!rows[0] || (owners && !owners.includes(rows[0].owner_member_id))) throw notFound("Company");
  }

  async list(ctx: RequestContext, companyId: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      const owners = await visibleOwnerIds(tx, ctx.memberId, grants.require("company:read"));
      const { rows: co } = await tx.query<{ owner_member_id: string }>(
        "SELECT owner_member_id FROM companies WHERE id = $1",
        [companyId],
      );
      if (!co[0] || (owners && !owners.includes(co[0].owner_member_id))) throw notFound("Company");
      const { rows } = await tx.query(
        `SELECT ${ACCESS_COLUMNS} FROM ${ACCESS_FROM} WHERE a.company_id = $1
          ORDER BY (a.status = 'active') DESC, a.created_at DESC`,
        [companyId],
      );
      return rows;
    });
  }

  /** Give a contact access (or send a fresh invitation if they already have it). */
  async invite(ctx: RequestContext, contactId: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { rows } = await tx.query<{
        id: string;
        company_id: string | null;
        email: string | null;
        first_name: string;
        last_name: string | null;
        archived_at: Date | null;
      }>("SELECT id, company_id, email, first_name, last_name, archived_at FROM contacts WHERE id = $1", [
        contactId,
      ]);
      const contact = rows[0];
      if (!contact) throw notFound("Contact");
      if (!contact.company_id) throw notFound("Contact");
      await this.manageable(tx, ctx, contact.company_id);
      if (contact.archived_at)
        throw new AppError("invalid_state_transition", "This contact is archived. Restore it first.");
      if (!contact.email)
        throw validation("The contact has no email address", [
          { field: "email", code: "required", message: "Add an email address to the contact first" },
        ]);
      const now = this.clock.now();
      const { rows: existing } = await tx.query<{ id: string }>(
        "SELECT id FROM portal_access WHERE contact_id = $1 AND status = 'active' FOR UPDATE",
        [contactId],
      );
      let accessId = existing[0]?.id;
      if (accessId) {
        await tx.query("UPDATE portal_access SET last_invited_at = $2 WHERE id = $1", [accessId, now]);
      } else {
        accessId = newId();
        await tx.query(
          `INSERT INTO portal_access (id, organization_id, company_id, contact_id, invited_at, invited_by, last_invited_at)
           VALUES ($1,$2,$3,$4,$5,$6,$5)`,
          [accessId, ctx.orgId, contact.company_id, contactId, now, actorUserId(ctx)],
        );
      }
      await this.sendLink(
        tx,
        ctx.orgId,
        accessId,
        "invite",
        contact.email,
        fullName(contact.first_name, null),
      );
      await writeAudit(tx, ctx, {
        action: existing[0] ? "portal.invitation_resent" : "portal.access_granted",
        entityType: "portal_access",
        entityId: accessId,
        changes: { contact_id: contactId, email: contact.email },
      });
      const { rows: out } = await tx.query(`SELECT ${ACCESS_COLUMNS} FROM ${ACCESS_FROM} WHERE a.id = $1`, [
        accessId,
      ]);
      return out[0];
    });
  }

  /** End the access and every portal session it has. */
  async revoke(ctx: RequestContext, accessId: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { rows } = await tx.query<{ company_id: string; status: string; contact_id: string }>(
        "SELECT company_id, status, contact_id FROM portal_access WHERE id = $1 FOR UPDATE",
        [accessId],
      );
      if (!rows[0]) throw notFound("Portal access");
      await this.manageable(tx, ctx, rows[0].company_id);
      if (rows[0].status === "revoked")
        throw new AppError("invalid_state_transition", "This access has already been revoked");
      const now = this.clock.now();
      await tx.query(
        "UPDATE portal_access SET status = 'revoked', revoked_at = $2, revoked_by = $3 WHERE id = $1",
        [accessId, now, actorUserId(ctx)],
      );
      const { rowCount } = await tx.query(
        "UPDATE portal_sessions SET revoked_at = $2 WHERE access_id = $1 AND revoked_at IS NULL",
        [accessId, now],
      );
      await writeAudit(tx, ctx, {
        action: "portal.access_revoked",
        entityType: "portal_access",
        entityId: accessId,
        changes: { contact_id: rows[0].contact_id, sessions_ended: rowCount },
      });
      const { rows: out } = await tx.query(`SELECT ${ACCESS_COLUMNS} FROM ${ACCESS_FROM} WHERE a.id = $1`, [
        accessId,
      ]);
      return out[0];
    });
  }

  private async sendLink(
    tx: Tx,
    orgId: string,
    accessId: string,
    purpose: "invite" | "sign_in",
    email: string,
    name: string,
  ) {
    const now = this.clock.now();
    const token = newToken();
    const expires =
      purpose === "invite"
        ? new Date(now.getTime() + INVITE_LINK_DAYS * 86_400_000)
        : new Date(now.getTime() + SIGN_IN_LINK_MINUTES * 60_000);
    await tx.query(
      `INSERT INTO portal_link_tokens (id, organization_id, access_id, token_hash, purpose, expires_at, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [newId(), orgId, accessId, hashToken(token), purpose, expires, now],
    );
    const org = await orgDisplayName(tx);
    const url = `${this.webPublicUrl.replace(/\/$/, "")}/portal/s/${token}`;
    const body =
      purpose === "invite"
        ? [
            `Dear ${name},`,
            "",
            `${org} has given you access to its customer portal. There you can see and download your invoices,`,
            "quotations, payments, receipts and statement, accept quotations and pay invoices online.",
            "",
            `Open the portal: ${url}`,
            "",
            `This link works once and expires in ${INVITE_LINK_DAYS} days. Afterwards, sign in from the portal page`,
            "with this email address and we will send you a new link. You never need a password.",
            "",
            "Regards,",
            org,
          ]
        : [
            `Dear ${name},`,
            "",
            `Use this link to sign in to the ${org} customer portal:`,
            url,
            "",
            `It works once and expires in ${SIGN_IN_LINK_MINUTES} minutes. If you did not ask to sign in, you can ignore this email.`,
            "",
            "Regards,",
            org,
          ];
    await queueEmail(tx, orgId, {
      to: [email],
      subject:
        purpose === "invite" ? `Your customer portal at ${org}` : `Sign in to the ${org} customer portal`,
      body: body.join("\n"),
      relatedType: "portal_access",
      relatedId: accessId,
      userId: null,
    });
  }

  // ------------------------------------------------------------------ customer side
  /**
   * Email a sign-in link to every active access with this address. The answer never says whether
   * the address has access, so it cannot be used to find out who is a customer.
   */
  async requestLink(email: string) {
    const found = await withoutTenant(this.db, async (tx) => {
      const { rows } = await tx.query<{ organization_id: string; access_id: string }>(
        "SELECT * FROM app_portal_access_for_email($1)",
        [email],
      );
      return rows;
    });
    const since = new Date(this.clock.now().getTime() - 15 * 60_000);
    for (const f of found)
      await withTenant(this.db, f.organization_id, async (tx) => {
        const { rows } = await tx.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM portal_link_tokens WHERE access_id = $1 AND purpose = 'sign_in' AND created_at > $2",
          [f.access_id, since],
        );
        if (rows[0]!.n >= LINKS_PER_WINDOW) return;
        const { rows: c } = await tx.query<{ email: string; first_name: string }>(
          `SELECT c.email, c.first_name FROM portal_access a JOIN contacts c ON c.id = a.contact_id
            WHERE a.id = $1 AND a.status = 'active'`,
          [f.access_id],
        );
        if (c[0])
          await this.sendLink(tx, f.organization_id, f.access_id, "sign_in", c[0].email, c[0].first_name);
      });
  }

  /** Use a one-time link and start a portal session. */
  async signIn(token: string, client: PortalClient) {
    const invalid = () =>
      new AppError("unauthenticated", "This link has expired or was already used. Ask for a new one.");
    const found = await withoutTenant(this.db, async (tx) => {
      const { rows } = await tx.query<{ organization_id: string; access_id: string }>(
        "SELECT * FROM app_find_portal_link($1)",
        [hashToken(token)],
      );
      return rows[0];
    });
    if (!found) throw invalid();
    return withTenant(this.db, found.organization_id, async (tx) => {
      const now = this.clock.now();
      const { rows } = await tx.query<{ id: string; expires_at: Date; used_at: Date | null }>(
        "SELECT id, expires_at, used_at FROM portal_link_tokens WHERE token_hash = $1 FOR UPDATE",
        [hashToken(token)],
      );
      const link = rows[0];
      if (!link || link.used_at || link.expires_at <= now) throw invalid();
      const { rows: acc } = await tx.query(
        `SELECT a.id FROM portal_access a JOIN contacts c ON c.id = a.contact_id
          WHERE a.id = $1 AND a.status = 'active' AND c.archived_at IS NULL AND c.email IS NOT NULL`,
        [found.access_id],
      );
      if (!acc[0]) throw invalid();
      await tx.query("UPDATE portal_link_tokens SET used_at = $2 WHERE id = $1", [link.id, now]);
      await tx.query("UPDATE portal_access SET last_sign_in_at = $2 WHERE id = $1", [found.access_id, now]);
      const sessionToken = newToken();
      const sessionId = newId();
      const expiresAt = new Date(now.getTime() + PORTAL_SESSION_HOURS * 3_600_000);
      await tx.query(
        `INSERT INTO portal_sessions (id, organization_id, access_id, token_hash, created_at, expires_at, last_seen_at, ip, user_agent)
         VALUES ($1,$2,$3,$4,$5,$6,$5,$7,$8)`,
        [
          sessionId,
          found.organization_id,
          found.access_id,
          hashToken(sessionToken),
          now,
          expiresAt,
          client.ip,
          client.userAgent?.slice(0, 500) ?? null,
        ],
      );
      await writeAudit(tx, portalContext({ orgId: found.organization_id }, client), {
        action: "portal.signed_in",
        entityType: "portal_access",
        entityId: found.access_id,
        changes: { session_id: sessionId },
      });
      return { token: sessionToken, csrf: newToken(24), expiresAt };
    });
  }

  /** Resolve a portal session cookie, or null when it is missing, expired, idle or revoked. */
  async authenticate(token: string | undefined): Promise<PortalPrincipal | null> {
    if (!token) return null;
    const found = await withoutTenant(this.db, async (tx) => {
      const { rows } = await tx.query<{ organization_id: string; session_id: string }>(
        "SELECT * FROM app_find_portal_session($1)",
        [hashToken(token)],
      );
      return rows[0];
    });
    if (!found) return null;
    return withTenant(this.db, found.organization_id, async (tx) => {
      const now = this.clock.now();
      const idleSince = new Date(now.getTime() - PORTAL_IDLE_MINUTES * 60_000);
      const { rows } = await tx.query<{
        access_id: string;
        company_id: string;
        contact_id: string;
        first_name: string;
        last_name: string | null;
        email: string;
        last_seen_at: Date;
      }>(
        `SELECT s.access_id, a.company_id, a.contact_id, c.first_name, c.last_name, c.email, s.last_seen_at
           FROM portal_sessions s JOIN portal_access a ON a.id = s.access_id JOIN contacts c ON c.id = a.contact_id
          WHERE s.id = $1 AND s.revoked_at IS NULL AND s.expires_at > $2 AND s.last_seen_at > $3
            AND a.status = 'active' AND c.archived_at IS NULL AND c.email IS NOT NULL`,
        [found.session_id, now, idleSince],
      );
      const s = rows[0];
      if (!s) return null;
      if (now.getTime() - s.last_seen_at.getTime() > 60_000)
        await tx.query("UPDATE portal_sessions SET last_seen_at = $2 WHERE id = $1", [found.session_id, now]);
      return {
        orgId: found.organization_id,
        accessId: s.access_id,
        sessionId: found.session_id,
        companyId: s.company_id,
        contactId: s.contact_id,
        contactName: fullName(s.first_name, s.last_name),
        email: s.email,
      };
    });
  }

  async signOut(p: PortalPrincipal, client: PortalClient) {
    await withTenant(this.db, p.orgId, async (tx) => {
      await tx.query("UPDATE portal_sessions SET revoked_at = $2 WHERE id = $1 AND revoked_at IS NULL", [
        p.sessionId,
        this.clock.now(),
      ]);
      await writeAudit(tx, portalContext(p, client), {
        action: "portal.signed_out",
        entityType: "portal_access",
        entityId: p.accessId,
      });
    });
  }
}
