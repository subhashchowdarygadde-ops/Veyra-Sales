import { writeAudit } from "../../../shared/audit.js";
import type { Clock } from "../../../shared/clock.js";
import type { RequestContext } from "../../../shared/context.js";
import { withTenant, type Db } from "../../../shared/db.js";
import { notFound } from "../../../shared/errors.js";
import { cursorFilter, decodeCursor, toPage } from "../../crm/index.js";

/**
 * A member's own in-app notifications (Phase 6c, ADR-0012). Every query is limited to the signed-in
 * member: nobody can read or mark someone else's notifications, whatever their role.
 */
export class NotificationService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  list(ctx: RequestContext, q: { unread?: boolean; cursor?: string; limit?: number }) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const limit = q.limit ?? 30;
      const params: unknown[] = [ctx.memberId];
      const cur = cursorFilter(decodeCursor(q.cursor), "n", params);
      params.push(limit + 1);
      const { rows } = await tx.query(
        `SELECT n.id, n.rule_key, n.title, n.body, n.link_path, n.subject_type, n.subject_id, n.created_at, n.read_at
           FROM notifications n
          WHERE n.recipient_member_id = $1 ${q.unread ? "AND n.read_at IS NULL" : ""} AND ${cur}
          ORDER BY n.created_at DESC, n.id DESC LIMIT $${params.length}`,
        params,
      );
      return toPage(rows, limit);
    });
  }

  unreadCount(ctx: RequestContext) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { rows } = await tx.query<{ unread: number }>(
        "SELECT count(*)::int AS unread FROM notifications WHERE recipient_member_id = $1 AND read_at IS NULL",
        [ctx.memberId],
      );
      return rows[0]!;
    });
  }

  markRead(ctx: RequestContext, id: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { rows } = await tx.query(
        "SELECT id, read_at FROM notifications WHERE id = $1 AND recipient_member_id = $2",
        [id, ctx.memberId],
      );
      if (!rows[0]) throw notFound("Notification");
      if (!rows[0].read_at)
        await tx.query("UPDATE notifications SET read_at = $2 WHERE id = $1", [id, this.clock.now()]);
      return { id, read: true };
    });
  }

  markAllRead(ctx: RequestContext) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { rowCount } = await tx.query(
        "UPDATE notifications SET read_at = $2 WHERE recipient_member_id = $1 AND read_at IS NULL",
        [ctx.memberId, this.clock.now()],
      );
      await writeAudit(tx, ctx, {
        action: "notifications.marked_read",
        entityType: "notification",
        entityId: null,
        changes: { count: rowCount ?? 0 },
      });
      return { marked: rowCount ?? 0 };
    });
  }
}
