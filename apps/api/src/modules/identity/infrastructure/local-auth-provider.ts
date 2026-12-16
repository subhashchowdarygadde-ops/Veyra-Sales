import { hash, verify } from "@node-rs/argon2";
import type { Clock } from "../../../shared/clock.js";
import { HOUR } from "../../../shared/clock.js";
import type { Principal } from "../../../shared/context.js";
import { withoutTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError } from "../../../shared/errors.js";
import { hashToken, newId, newToken } from "../../../shared/ids.js";
import type { AuthProvider } from "../application/auth-provider.js";

// A real hash of a random secret, verified when the email does not exist so that response time
// does not reveal which emails are registered.
let dummyHash: Promise<string> | null = null;
const getDummyHash = () => (dummyHash ??= hash(newToken()));

export async function hashPassword(password: string): Promise<string> {
  // Argon2id with library defaults (m=19 MiB, t=2, p=1), per OWASP password storage guidance.
  return hash(password);
}

export interface SessionPolicy {
  /** A session with no request for this long ends. */
  idleMinutes: number;
  /** Wrong passwords in a row before the account refuses sign-in for lockoutMinutes. */
  lockoutThreshold: number;
  lockoutMinutes: number;
}

export const DEFAULT_SESSION_POLICY: SessionPolicy = {
  idleMinutes: 60,
  lockoutThreshold: 10,
  lockoutMinutes: 15,
};

type LoginOutcome =
  | { ok: true; token: string; principal: Principal }
  | { ok: false; lockedNow: { userId: string; email: string; name: string } | null };

export class LocalAuthProvider implements AuthProvider {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly sessionTtlHours: number,
    private readonly policy: SessionPolicy = DEFAULT_SESSION_POLICY,
    /** Told when an account has just been locked, e.g. to email its owner. */
    private readonly onLocked?: (user: { userId: string; email: string; name: string }) => Promise<void>,
  ) {}

  async authenticate(sessionToken: string | undefined): Promise<Principal | null> {
    if (!sessionToken) return null;
    return withoutTenant(this.db, async (tx) => {
      const { rows } = await tx.query<{
        session_id: string;
        user_id: string;
        email: string;
        name: string;
        active_org_id: string | null;
        expires_at: Date;
        last_seen_at: Date;
      }>(
        `SELECT s.id AS session_id, u.id AS user_id, u.email, u.name, s.active_org_id, s.expires_at, s.last_seen_at
           FROM sessions s JOIN users u ON u.id = s.user_id
          WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND u.status = 'active'`,
        [hashToken(sessionToken)],
      );
      const row = rows[0];
      const now = this.clock.now().getTime();
      if (!row || row.expires_at.getTime() <= now) return null;
      if (now - row.last_seen_at.getTime() >= this.policy.idleMinutes * 60_000) {
        // Idle too long: end the session for good, so the cookie cannot be revived later.
        await tx.query("UPDATE sessions SET revoked_at = $2 WHERE id = $1", [
          row.session_id,
          this.clock.now(),
        ]);
        return null;
      }
      await tx.query("UPDATE sessions SET last_seen_at = $2 WHERE id = $1", [
        row.session_id,
        this.clock.now(),
      ]);
      const memberId = row.active_org_id ? await activeMemberId(tx, row.user_id, row.active_org_id) : null;
      return {
        principalType: "user",
        userId: row.user_id,
        sessionId: row.session_id,
        email: row.email,
        name: row.name,
        // A session pointing at an org the user no longer belongs to behaves as "no org selected".
        orgId: memberId ? row.active_org_id : null,
        memberId,
      };
    });
  }

  async login(input: { email: string; password: string; ip: string | null; userAgent: string | null }) {
    // The attempt is recorded in its own transaction, which commits even when the password is
    // wrong; the error is thrown only afterwards.
    const outcome = await withoutTenant(this.db, (tx) => this.attempt(tx, input));
    if (!outcome.ok) {
      if (outcome.lockedNow && this.onLocked) await this.onLocked(outcome.lockedNow);
      // One answer for a wrong password, an unknown email, a disabled or a locked account.
      throw new AppError("unauthenticated", "Email or password is incorrect");
    }
    return { token: outcome.token, principal: outcome.principal };
  }

  private async attempt(
    tx: Tx,
    input: { email: string; password: string; ip: string | null; userAgent: string | null },
  ): Promise<LoginOutcome> {
    const now = this.clock.now();
    const { rows } = await tx.query<{
      id: string;
      email: string;
      name: string;
      password_hash: string | null;
      status: string;
      failed_login_count: number;
      locked_until: Date | null;
    }>(
      `SELECT id, email, name, password_hash, status, failed_login_count, locked_until
         FROM users WHERE email = $1 FOR UPDATE`,
      [input.email],
    );
    const user = rows[0];
    // Always verify a hash, so response time does not reveal whether the email exists or is locked.
    const ok = await verify(user?.password_hash ?? (await getDummyHash()), input.password).catch(() => false);
    if (!user || !user.password_hash || user.status !== "active") return { ok: false, lockedNow: null };
    if (user.locked_until && user.locked_until.getTime() > now.getTime())
      return { ok: false, lockedNow: null };
    if (!ok) {
      const failures = user.failed_login_count + 1;
      const lock = failures >= this.policy.lockoutThreshold;
      await tx.query("UPDATE users SET failed_login_count = $2, locked_until = $3 WHERE id = $1", [
        user.id,
        lock ? 0 : failures,
        lock ? new Date(now.getTime() + this.policy.lockoutMinutes * 60_000) : user.locked_until,
      ]);
      return { ok: false, lockedNow: lock ? { userId: user.id, email: user.email, name: user.name } : null };
    }
    if (user.failed_login_count > 0 || user.locked_until) {
      await tx.query("UPDATE users SET failed_login_count = 0, locked_until = NULL WHERE id = $1", [user.id]);
    }
    // Default the session to the user's first active organization, if any.
    const { rows: orgs } = await tx.query<{ organization_id: string; member_id: string }>(
      "SELECT organization_id, member_id FROM app_user_memberships($1) WHERE member_status = 'active' AND org_status = 'active' LIMIT 1",
      [user.id],
    );
    const org = orgs[0] ?? null;
    const { token, sessionId } = await createSession(
      tx,
      this.clock,
      this.sessionTtlHours,
      user.id,
      org?.organization_id ?? null,
      input.ip,
      input.userAgent,
    );
    return {
      ok: true,
      token,
      principal: {
        principalType: "user",
        userId: user.id,
        sessionId,
        email: user.email,
        name: user.name,
        orgId: org?.organization_id ?? null,
        memberId: org?.member_id ?? null,
      },
    };
  }

  async logout(sessionId: string): Promise<void> {
    await withoutTenant(this.db, (tx) =>
      tx.query("UPDATE sessions SET revoked_at = $2 WHERE id = $1", [sessionId, this.clock.now()]),
    );
  }
}

export async function createSession(
  tx: Tx,
  clock: Clock,
  ttlHours: number,
  userId: string,
  orgId: string | null,
  ip: string | null,
  userAgent: string | null,
) {
  const token = newToken();
  const sessionId = newId();
  const now = clock.now();
  await tx.query(
    `INSERT INTO sessions (id, user_id, token_hash, active_org_id, ip, user_agent, created_at, last_seen_at, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8)`,
    [
      sessionId,
      userId,
      hashToken(token),
      orgId,
      ip,
      userAgent,
      now,
      new Date(now.getTime() + ttlHours * HOUR),
    ],
  );
  return { token, sessionId };
}

async function activeMemberId(tx: Tx, userId: string, orgId: string): Promise<string | null> {
  const { rows } = await tx.query<{ member_id: string }>(
    "SELECT member_id FROM app_user_memberships($1) WHERE organization_id = $2 AND member_status = 'active' AND org_status = 'active'",
    [userId, orgId],
  );
  return rows[0]?.member_id ?? null;
}
