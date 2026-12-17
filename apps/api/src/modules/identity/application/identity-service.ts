import type { Clock } from "../../../shared/clock.js";
import { isUniqueViolation, withoutTenant, type Db, type Tx } from "../../../shared/db.js";
import { conflict } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { createSession, hashPassword } from "../infrastructure/local-auth-provider.js";

/**
 * User registration and session/organization switching. Users are global (one person can belong
 * to several organizations), so this service works outside tenant context.
 */
export class IdentityService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly sessionTtlHours: number,
  ) {}

  async signUp(input: {
    email: string;
    name: string;
    password: string;
    ip: string | null;
    userAgent: string | null;
  }) {
    const passwordHash = await hashPassword(input.password);
    return withoutTenant(this.db, async (tx) => {
      const userId = newId();
      try {
        await tx.query(
          "INSERT INTO users (id, email, name, password_hash, last_login_at) VALUES ($1, $2, $3, $4, $5)",
          [userId, input.email, input.name, passwordHash, this.clock.now()],
        );
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict("An account with this email already exists");
        throw err;
      }
      const session = await createSession(
        tx,
        this.clock,
        this.sessionTtlHours,
        userId,
        null,
        input.ip,
        input.userAgent,
      );
      return { userId, ...session };
    });
  }

  /** Create a user for an invitation flow inside an existing transaction. */
  async createUserInTx(tx: Tx, input: { email: string; name: string; password: string }): Promise<string> {
    const userId = newId();
    try {
      await tx.query(
        "INSERT INTO users (id, email, name, password_hash, email_verified_at) VALUES ($1, $2, $3, $4, now())",
        [userId, input.email, input.name, await hashPassword(input.password)],
      );
    } catch (err) {
      if (isUniqueViolation(err))
        throw conflict("An account with this email already exists; sign in to accept the invitation");
      throw err;
    }
    return userId;
  }

  async setActiveOrganization(sessionId: string, orgId: string): Promise<void> {
    await withoutTenant(this.db, (tx) =>
      tx.query("UPDATE sessions SET active_org_id = $2 WHERE id = $1", [sessionId, orgId]),
    );
  }

  /** Organizations the user belongs to (any status), for the organization switcher. */
  async memberships(userId: string) {
    return withoutTenant(this.db, async (tx) => {
      const { rows } = await tx.query<{
        organization_id: string;
        member_id: string;
        slug: string;
        display_name: string;
        member_status: string;
        org_status: string;
      }>("SELECT * FROM app_user_memberships($1)", [userId]);
      return rows;
    });
  }

  newSessionInTx(tx: Tx, userId: string, orgId: string | null, ip: string | null, userAgent: string | null) {
    return createSession(tx, this.clock, this.sessionTtlHours, userId, orgId, ip, userAgent);
  }
}
