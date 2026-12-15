import { diff, writeAudit } from "../../../shared/audit.js";
import type { Clock } from "../../../shared/clock.js";
import type { RequestContext } from "../../../shared/context.js";
import { withTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { enqueueEvent } from "../../../shared/outbox.js";
import { loadGrants, type Grants } from "../../organization/index.js";
import {
  assertAssignableOwner,
  assertReadable,
  assertWritable,
  canSee,
  cursorFilter,
  decodeCursor,
  ownerFilter,
  ownersFor,
  setClause,
  toPage,
} from "./common.js";

export type ActivityType = "task" | "call" | "meeting" | "follow_up" | "note";
export type ActivityView = "my" | "today" | "upcoming" | "overdue" | "completed" | "all";

export interface ActivityInput {
  type: ActivityType;
  title: string;
  description?: string | null;
  due_at?: string | null;
  priority?: "low" | "normal" | "high";
  reminder_at?: string | null;
  assigned_member_id?: string;
  lead_id?: string | null;
  contact_id?: string | null;
  company_id?: string | null;
  deal_id?: string | null;
}

const ACTIVITY_COLUMNS = `a.id, a.type, a.title, a.description, a.due_at, a.priority, a.status, a.outcome, a.reminder_at,
  a.completed_at, a.assigned_member_id, a.lead_id, a.contact_id, a.company_id, a.deal_id, a.created_at, a.updated_at, a.created_by,
  (SELECT u.name FROM organization_members m JOIN users u ON u.id = m.user_id WHERE m.id = a.assigned_member_id) AS assigned_name,
  (SELECT l.number || ' ' || l.first_name FROM leads l WHERE l.id = a.lead_id) AS lead_label,
  (SELECT trim(c.first_name || ' ' || coalesce(c.last_name, '')) FROM contacts c WHERE c.id = a.contact_id) AS contact_label,
  (SELECT co.name FROM companies co WHERE co.id = a.company_id) AS company_label,
  (SELECT d.number || ' ' || d.name FROM deals d WHERE d.id = a.deal_id) AS deal_label`;

const CONTEXT = [
  { key: "lead_id", table: "leads", permission: "lead:read", label: "Lead" },
  { key: "contact_id", table: "contacts", permission: "contact:read", label: "Contact" },
  { key: "company_id", table: "companies", permission: "company:read", label: "Company" },
  { key: "deal_id", table: "deals", permission: "deal:read", label: "Deal" },
] as const;

async function loadActivity(tx: Tx, id: string, lock = false) {
  if (lock) await tx.query("SELECT 1 FROM activities WHERE id = $1 FOR UPDATE", [id]);
  const { rows } = await tx.query(`SELECT ${ACTIVITY_COLUMNS} FROM activities a WHERE a.id = $1`, [id]);
  if (!rows[0]) throw notFound("Activity");
  return rows[0];
}

/** Every linked record must exist in this organization and be visible to the caller. */
async function assertContext(tx: Tx, grants: Grants, memberId: string, input: Partial<ActivityInput>) {
  for (const c of CONTEXT) {
    const id = input[c.key];
    if (!id) continue;
    const { rows } = await tx.query<{ owner_member_id: string }>(
      `SELECT owner_member_id FROM ${c.table} WHERE id = $1`,
      [id],
    );
    const scope = grants.scope(c.permission);
    if (
      !rows[0] ||
      !scope ||
      !canSee(await ownersFor(tx, grants, memberId, c.permission), rows[0].owner_member_id)
    )
      throw validation(`${c.label} not found`, [
        { field: c.key, code: "not_found", message: `Choose an existing ${c.label.toLowerCase()}` },
      ]);
  }
}

/** Start and end of "today" in the organization's timezone, as instants. */
async function todayBounds(tx: Tx, now: Date): Promise<{ start: Date; end: Date }> {
  const { rows } = await tx.query<{ start: Date; end: Date }>(
    `SELECT (date_trunc('day', $1::timestamptz AT TIME ZONE o.timezone)) AT TIME ZONE o.timezone AS start,
            (date_trunc('day', $1::timestamptz AT TIME ZONE o.timezone) + interval '1 day') AT TIME ZONE o.timezone AS end
       FROM organizations o WHERE o.id = app_current_org()`,
    [now],
  );
  return rows[0]!;
}

export interface ActivityListQuery {
  view: ActivityView;
  type?: ActivityType;
  assigned_member_id?: string;
  lead_id?: string;
  contact_id?: string;
  company_id?: string;
  deal_id?: string;
  limit: number;
  cursor?: string;
}

export class ActivityService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  /**
   * Views: my (my open items), today, overdue, upcoming (open, sorted by due date), completed and
   * all (newest first, cursor-paginated). Notes appear only in `all` and record timelines.
   */
  async list(ctx: RequestContext, query: ActivityListQuery) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      const owners = await ownersFor(tx, grants, ctx.memberId, "activity:read");
      const now = this.clock.now();
      const params: unknown[] = [];
      const where = [ownerFilter(owners, "a.assigned_member_id", params)];
      const openView = ["my", "today", "upcoming", "overdue"].includes(query.view);
      if (openView) where.push("a.status = 'open' AND a.type <> 'note'");
      if (query.view === "my") {
        params.push(ctx.memberId);
        where.push(`a.assigned_member_id = $${params.length}`);
      } else if (query.view === "today") {
        const { start, end } = await todayBounds(tx, now);
        params.push(start, end);
        where.push(`a.due_at >= $${params.length - 1} AND a.due_at < $${params.length}`);
      } else if (query.view === "overdue") {
        params.push(now);
        where.push(`a.due_at < $${params.length}`);
      } else if (query.view === "upcoming") {
        const { end } = await todayBounds(tx, now);
        params.push(end);
        where.push(`a.due_at >= $${params.length}`);
      } else if (query.view === "completed") {
        where.push("a.status = 'completed' AND a.type <> 'note'");
      }
      for (const col of ["type", "assigned_member_id", "lead_id", "contact_id", "deal_id"] as const) {
        if (query[col]) {
          params.push(query[col]);
          where.push(`a.${col} = $${params.length}`);
        }
      }
      if (query.company_id) {
        // A company's timeline includes activities on its contacts and deals.
        params.push(query.company_id);
        const p = `$${params.length}`;
        where.push(`(a.company_id = ${p} OR a.contact_id IN (SELECT id FROM contacts WHERE company_id = ${p})
                     OR a.deal_id IN (SELECT id FROM deals WHERE company_id = ${p}))`);
      }
      if (openView) {
        params.push(query.limit + 1);
        const { rows } = await tx.query(
          `SELECT ${ACTIVITY_COLUMNS} FROM activities a WHERE ${where.join(" AND ")}
            ORDER BY a.due_at NULLS LAST, a.priority = 'high' DESC, a.id LIMIT $${params.length}`,
          params,
        );
        return { items: rows.slice(0, query.limit), has_more: rows.length > query.limit, next_cursor: null };
      }
      where.push(cursorFilter(decodeCursor(query.cursor), "a", params));
      params.push(query.limit + 1);
      const { rows } = await tx.query(
        `SELECT ${ACTIVITY_COLUMNS} FROM activities a WHERE ${where.join(" AND ")}
          ORDER BY a.created_at DESC, a.id DESC LIMIT $${params.length}`,
        params,
      );
      return toPage(rows, query.limit);
    });
  }

  /** Counts for the dashboard and navigation badges. */
  async summary(ctx: RequestContext) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      await loadGrants(tx, ctx.memberId).then((g) => g.require("activity:read"));
      const now = this.clock.now();
      const { start, end } = await todayBounds(tx, now);
      const { rows } = await tx.query(
        `SELECT count(*) FILTER (WHERE due_at < $2)::int AS overdue,
                count(*) FILTER (WHERE due_at >= $3 AND due_at < $4)::int AS today,
                count(*) FILTER (WHERE due_at >= $4)::int AS upcoming,
                count(*)::int AS open
           FROM activities WHERE assigned_member_id = $1 AND status = 'open' AND type <> 'note'`,
        [ctx.memberId, now, start, end],
      );
      return rows[0];
    });
  }

  async get(ctx: RequestContext, id: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      const activity = await loadActivity(tx, id);
      assertReadable(
        await ownersFor(tx, grants, ctx.memberId, "activity:read"),
        activity.assigned_member_id,
        "Activity",
      );
      return activity;
    });
  }

  async create(ctx: RequestContext, input: ActivityInput) {
    if (!CONTEXT.some((c) => input[c.key]))
      throw validation("Link the activity to a lead, contact, company or deal", [
        { field: "lead_id", code: "context_required", message: "Choose what this activity is about" },
      ]);
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      grants.require("activity:write");
      const assignee = input.assigned_member_id ?? ctx.memberId;
      await assertAssignableOwner(tx, grants, ctx.memberId, "activity:write", assignee);
      await assertContext(tx, grants, ctx.memberId, input);
      const now = this.clock.now();
      const isNote = input.type === "note";
      const id = newId();
      await tx.query(
        `INSERT INTO activities (id, organization_id, type, title, description, due_at, priority, status, reminder_at, completed_at,
           assigned_member_id, lead_id, contact_id, company_id, deal_id, created_at, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$17)`,
        [
          id,
          ctx.orgId,
          input.type,
          input.title,
          input.description ?? null,
          isNote ? null : (input.due_at ?? null),
          input.priority ?? "normal",
          isNote ? "completed" : "open",
          isNote ? null : (input.reminder_at ?? null),
          isNote ? now : null,
          assignee,
          input.lead_id ?? null,
          input.contact_id ?? null,
          input.company_id ?? null,
          input.deal_id ?? null,
          now,
          ctx.userId,
        ],
      );
      await writeAudit(tx, ctx, {
        action: isNote ? "note.created" : "activity.created",
        entityType: "activity",
        entityId: id,
        changes: { ...input },
      });
      return loadActivity(tx, id);
    });
  }

  async update(
    ctx: RequestContext,
    id: string,
    patch: Partial<Omit<ActivityInput, "type">> & { outcome?: string | null },
  ) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      const before = await loadActivity(tx, id, true);
      assertReadable(
        await ownersFor(tx, grants, ctx.memberId, "activity:read"),
        before.assigned_member_id,
        "Activity",
      );
      await assertWritable(tx, grants, ctx.memberId, "activity:write", before.assigned_member_id);
      if (patch.assigned_member_id && patch.assigned_member_id !== before.assigned_member_id)
        await assertAssignableOwner(tx, grants, ctx.memberId, "activity:write", patch.assigned_member_id);
      await assertContext(tx, grants, ctx.memberId, patch);
      const merged = { ...before, ...patch };
      if (!CONTEXT.some((c) => merged[c.key]))
        throw validation("An activity must stay linked to a lead, contact, company or deal");
      const normalized: Record<string, unknown> = { ...patch };
      for (const k of ["due_at", "reminder_at"] as const) if (patch[k]) normalized[k] = new Date(patch[k]!);
      const changes = diff(before, normalized);
      for (const [k, v] of Object.entries(changes))
        if (v.from instanceof Date && v.to instanceof Date && v.from.getTime() === v.to.getTime())
          delete changes[k];
      if (Object.keys(changes).length) {
        const set = setClause(changes, ctx.userId);
        await tx.query(`UPDATE activities SET ${set.sql} WHERE id = $1`, [id, ...set.values]);
        await writeAudit(tx, ctx, {
          action: "activity.updated",
          entityType: "activity",
          entityId: id,
          changes,
        });
      }
      return loadActivity(tx, id);
    });
  }

  /** open -> completed | cancelled, and back to open. Completing a call/meeting on a lead stamps last contact. */
  async setStatus(
    ctx: RequestContext,
    id: string,
    status: "open" | "completed" | "cancelled",
    outcome?: string | null,
  ) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      const activity = await loadActivity(tx, id, true);
      assertReadable(
        await ownersFor(tx, grants, ctx.memberId, "activity:read"),
        activity.assigned_member_id,
        "Activity",
      );
      await assertWritable(tx, grants, ctx.memberId, "activity:write", activity.assigned_member_id);
      if (activity.type === "note")
        throw new AppError("invalid_state_transition", "Notes do not have a status");
      if (activity.status === status) return activity;
      const now = this.clock.now();
      await tx.query(
        `UPDATE activities SET status = $2, completed_at = CASE WHEN $2 = 'completed' THEN $3::timestamptz ELSE NULL END,
                outcome = coalesce($4, outcome), updated_by = $5 WHERE id = $1`,
        [id, status, now, outcome ?? null, ctx.userId],
      );
      if (
        status === "completed" &&
        activity.lead_id &&
        ["call", "meeting", "follow_up"].includes(activity.type)
      )
        await tx.query(
          "UPDATE leads SET last_contacted_at = $2 WHERE id = $1 AND (last_contacted_at IS NULL OR last_contacted_at < $2)",
          [activity.lead_id, now],
        );
      await writeAudit(tx, ctx, {
        action: `activity.${status === "open" ? "reopened" : status}`,
        entityType: "activity",
        entityId: id,
        changes: { status: { from: activity.status, to: status }, ...(outcome ? { outcome } : {}) },
      });
      if (status === "completed")
        await enqueueEvent(tx, ctx, {
          type: "activity.completed",
          subjectType: "activity",
          subjectId: id,
          data: {
            activity_id: id,
            type: activity.type,
            lead_id: activity.lead_id,
            contact_id: activity.contact_id,
            company_id: activity.company_id,
            deal_id: activity.deal_id,
          },
        });
      return loadActivity(tx, id);
    });
  }
}
