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

export class LocalAuthProvider implements AuthProvider {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly sessionTtlHours: number,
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
      }>(
        `SELECT s.id AS session_id, u.id AS user_id, u.email, u.name, s.active_org_id, s.expires_at
           FROM sessions s JOIN users u ON u.id = s.user_id
          WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND u.status = 'active'`,
        [hashToken(sessionToken)],
      );
      const row = rows[0];
      if (!row || row.expires_at.getTime() <= this.clock.now().getTime()) return null;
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
    return withoutTenant(this.db, async (tx) => {
      const { rows } = await tx.query<{
        id: string;
        email: string;
        name: string;
        password_hash: string | null;
        status: string;
      }>("SELECT id, email, name, password_hash, status FROM users WHERE email = $1", [input.email]);
      const user = rows[0];
      const ok = await verify(user?.password_hash ?? (await getDummyHash()), input.password).catch(
        () => false,
      );
      if (!user || !user.password_hash || !ok || user.status !== "active") {
        throw new AppError("unauthenticated", "Email or password is incorrect");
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
      const principal: Principal = {
        principalType: "user",
        userId: user.id,
        sessionId,
        email: user.email,
        name: user.name,
        orgId: org?.organization_id ?? null,
        memberId: org?.member_id ?? null,
      };
      return { token, principal };
    });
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
