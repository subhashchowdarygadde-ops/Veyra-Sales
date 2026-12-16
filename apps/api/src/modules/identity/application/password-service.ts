import { verify } from "@node-rs/argon2";
import type { Clock } from "../../../shared/clock.js";
import { withoutTenant, type Db, type Tx } from "../../../shared/db.js";
import { queueSystemEmail } from "../../../shared/email.js";
import { AppError } from "../../../shared/errors.js";
import { hashToken, newId, newToken } from "../../../shared/ids.js";
import { hashPassword } from "../infrastructure/local-auth-provider.js";

/** Reset links one account may ask for in RESET_WINDOW_MINUTES; further asks are answered the same and send nothing. */
const MAX_RESETS_PER_WINDOW = 3;
const RESET_WINDOW_MINUTES = 15;

export interface PasswordPolicy {
  resetTtlMinutes: number;
  lockoutMinutes: number;
  webPublicUrl: string;
}

/**
 * Password change, password reset by emailed one-time link, and the lockout notice (ADR-0014).
 * Users are global, so this works outside tenant context; emails go out as system emails.
 */
export class PasswordService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly policy: PasswordPolicy,
  ) {}

  /** Change the signed-in user's password. Every other session of the user ends. */
  async change(userId: string, sessionId: string, current: string, next: string) {
    const nextHash = await hashPassword(next);
    return withoutTenant(this.db, async (tx) => {
      const { rows } = await tx.query<{ password_hash: string | null }>(
        "SELECT password_hash FROM users WHERE id = $1 AND status = 'active' FOR UPDATE",
        [userId],
      );
      const hash = rows[0]?.password_hash;
      if (!hash || !(await verify(hash, current).catch(() => false))) {
        throw new AppError("validation_failed", "The current password is incorrect", [
          { field: "current_password", code: "incorrect", message: "The current password is incorrect" },
        ]);
      }
      if (current === next) {
        throw new AppError("validation_failed", "Choose a password you have not used here before", [
          {
            field: "new_password",
            code: "unchanged",
            message: "The new password is the same as the current one",
          },
        ]);
      }
      await this.setPassword(tx, userId, nextHash);
      const ended = await tx.query(
        "UPDATE sessions SET revoked_at = $3 WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL",
        [userId, sessionId, this.clock.now()],
      );
      return { other_sessions_ended: ended.rowCount ?? 0 };
    });
  }

  /**
   * Email a reset link if the address belongs to an active account with a password. The caller
   * always gets the same answer, so this cannot be used to find out which emails have accounts.
   */
  async requestReset(email: string, ip: string | null): Promise<void> {
    const now = this.clock.now();
    await withoutTenant(this.db, async (tx) => {
      const { rows } = await tx.query<{ id: string; name: string; email: string }>(
        "SELECT id, name, email FROM users WHERE email = $1 AND status = 'active' AND password_hash IS NOT NULL FOR UPDATE",
        [email],
      );
      const user = rows[0];
      if (!user) return;
      const { rows: recent } = await tx.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM password_resets WHERE user_id = $1 AND created_at > $2",
        [user.id, new Date(now.getTime() - RESET_WINDOW_MINUTES * 60_000)],
      );
      if (recent[0]!.n >= MAX_RESETS_PER_WINDOW) return;
      const token = newToken();
      const id = newId();
      await tx.query(
        "INSERT INTO password_resets (id, user_id, token_hash, created_at, expires_at, ip) VALUES ($1, $2, $3, $4, $5, $6)",
        [
          id,
          user.id,
          hashToken(token),
          now,
          new Date(now.getTime() + this.policy.resetTtlMinutes * 60_000),
          ip,
        ],
      );
      await queueSystemEmail(tx, {
        to: user.email,
        subject: "Reset your VEYRA Sales password",
        body: [
          `Hello ${user.name},`,
          "",
          "Someone asked to reset the password of your VEYRA Sales account. To choose a new password, open this link:",
          "",
          this.resetLink(token),
          "",
          `The link works once and expires in ${this.policy.resetTtlMinutes} minutes. Choosing a new password signs you out everywhere.`,
          "",
          "If you did not ask for this, ignore this email: your password stays as it is.",
        ].join("\n"),
        relatedType: "password_reset",
        relatedId: id,
      });
    });
  }

  /** Set a new password with a reset link. The link is spent and every session of the user ends. */
  async reset(token: string, next: string): Promise<void> {
    const nextHash = await hashPassword(next);
    const now = this.clock.now();
    await withoutTenant(this.db, async (tx) => {
      const { rows } = await tx.query<{ id: string; user_id: string }>(
        `SELECT r.id, r.user_id FROM password_resets r JOIN users u ON u.id = r.user_id
          WHERE r.token_hash = $1 AND r.used_at IS NULL AND r.expires_at > $2 AND u.status = 'active'
          FOR UPDATE OF r`,
        [hashToken(token), now],
      );
      const link = rows[0];
      if (!link) {
        throw new AppError(
          "validation_failed",
          "This link has expired or was already used. Ask for a new one.",
          [
            {
              field: "token",
              code: "invalid_or_expired",
              message: "This link has expired or was already used",
            },
          ],
        );
      }
      // Spend this link and any other open link of the same account.
      await tx.query("UPDATE password_resets SET used_at = $2 WHERE user_id = $1 AND used_at IS NULL", [
        link.user_id,
        now,
      ]);
      await this.setPassword(tx, link.user_id, nextHash);
      await tx.query("UPDATE sessions SET revoked_at = $2 WHERE user_id = $1 AND revoked_at IS NULL", [
        link.user_id,
        now,
      ]);
    });
  }

  /** Tell the owner of an account that was just locked after repeated wrong passwords. */
  async notifyLocked(user: { userId: string; email: string; name: string }): Promise<void> {
    await withoutTenant(this.db, (tx) =>
      queueSystemEmail(tx, {
        to: user.email,
        subject: "Sign-in to your VEYRA Sales account was paused",
        body: [
          `Hello ${user.name},`,
          "",
          `We paused sign-in to your VEYRA Sales account for ${this.policy.lockoutMinutes} minutes after several wrong passwords in a row.`,
          "",
          "If this was you, wait and try again, or reset your password:",
          `${this.policy.webPublicUrl}/forgot-password`,
          "",
          "If it was not you, someone may be guessing your password. Resetting it is a good idea.",
        ].join("\n"),
        relatedType: "user",
        relatedId: user.userId,
      }),
    );
  }

  private resetLink(token: string): string {
    // The token travels in the fragment, which browsers never send to servers or in Referer headers.
    return `${this.policy.webPublicUrl}/reset-password#token=${token}`;
  }

  private async setPassword(tx: Tx, userId: string, hash: string) {
    await tx.query(
      "UPDATE users SET password_hash = $2, password_changed_at = $3, failed_login_count = 0, locked_until = NULL WHERE id = $1",
      [userId, hash, this.clock.now()],
    );
  }
}
