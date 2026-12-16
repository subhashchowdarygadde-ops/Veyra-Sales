import { Decimal, getCurrency, isSupportedCurrency } from "@veyra-sales/money";
export { normalizeMoney } from "./common.js";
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
  cursorFilter,
  decodeCursor,
  likePattern,
  nextNumber,
  ownerFilter,
  ownersFor,
  setClause,
  setTags,
  tagFilter,
  toPage,
  withTags,
  normalizeMoney,
} from "./common.js";
import { ensureDefaultPipeline, loadStage } from "./pipeline-service.js";

export interface DealInput {
  name: string;
  company_id: string;
  primary_contact_id?: string | null;
  pipeline_id?: string;
  stage_id?: string;
  value?: string;
  currency?: string;
  expected_close_date?: string | null;
  source?: string | null;
  description?: string | null;
  competitor?: string | null;
  owner_member_id?: string;
  tags?: string[];
  lead_id?: string | null;
}

export const DEAL_COLUMNS = `d.id, d.number, d.name, d.company_id, d.primary_contact_id, d.pipeline_id, d.stage_id, d.status,
  d.value, d.currency, d.expected_close_date, d.source, d.description, d.competitor, d.lost_reason, d.won_at, d.lost_at,
  d.lead_id, d.owner_member_id, d.stage_entered_at, d.archived_at, d.created_at, d.updated_at,
  co.name AS company_name, s.name AS stage_name, s.kind AS stage_kind, s.probability::text AS probability,
  (SELECT trim(ct.first_name || ' ' || coalesce(ct.last_name, '')) FROM contacts ct WHERE ct.id = d.primary_contact_id) AS primary_contact_name`;
export const DEAL_FROM = `deals d JOIN companies co ON co.id = d.company_id JOIN pipeline_stages s ON s.id = d.stage_id`;

export async function loadDeal(tx: Tx, id: string, lock = false) {
  if (lock) await tx.query("SELECT 1 FROM deals WHERE id = $1 FOR UPDATE", [id]);
  const { rows } = await tx.query(`SELECT ${DEAL_COLUMNS} FROM ${DEAL_FROM} WHERE d.id = $1`, [id]);
  if (!rows[0]) throw notFound("Deal");
  return rows[0];
}

async function assertDealLinks(tx: Tx, companyId: string, contactId: string | null | undefined) {
  const { rows } = await tx.query("SELECT archived_at FROM companies WHERE id = $1", [companyId]);
  if (!rows[0])
    throw validation("Company does not exist", [
      { field: "company_id", code: "not_found", message: "Choose an existing company" },
    ]);
  if (rows[0].archived_at)
    throw validation("Company is archived", [
      { field: "company_id", code: "archived", message: "Restore the company first" },
    ]);
  if (contactId) {
    const { rows: c } = await tx.query(
      "SELECT company_id FROM contacts WHERE id = $1 AND archived_at IS NULL",
      [contactId],
    );
    if (!c[0])
      throw validation("Contact does not exist", [
        { field: "primary_contact_id", code: "not_found", message: "Choose an existing contact" },
      ]);
    if (c[0].company_id && c[0].company_id !== companyId)
      throw validation("The contact belongs to another company", [
        {
          field: "primary_contact_id",
          code: "company_mismatch",
          message: "Choose a contact of this company",
        },
      ]);
  }
}

export async function insertDeal(
  tx: Tx,
  ctx: RequestContext,
  grants: Grants,
  input: DealInput,
  now: Date,
): Promise<string> {
  const ownerId = input.owner_member_id ?? ctx.memberId;
  await assertAssignableOwner(tx, grants, ctx.memberId, "deal:write", ownerId);
  await assertDealLinks(tx, input.company_id, input.primary_contact_id);

  let pipelineId = input.pipeline_id ?? null;
  let stageId = input.stage_id ?? null;
  if (stageId) {
    const stage = await loadStage(tx, stageId);
    if (pipelineId && stage.pipeline_id !== pipelineId)
      throw validation("The stage belongs to another pipeline", [
        { field: "stage_id", code: "pipeline_mismatch", message: "Choose a stage of this pipeline" },
      ]);
    if (stage.archived_at)
      throw validation("The stage is archived", [
        { field: "stage_id", code: "archived", message: "Choose an active stage" },
      ]);
    if (stage.kind !== "open")
      throw validation("New deals start in an open stage; move them to won or lost afterwards", [
        { field: "stage_id", code: "not_open", message: "Choose an open stage" },
      ]);
    pipelineId = stage.pipeline_id;
  } else {
    pipelineId ??= await ensureDefaultPipeline(tx, ctx.orgId);
    const { rows } = await tx.query<{ id: string }>(
      `SELECT s.id FROM pipeline_stages s JOIN pipelines p ON p.id = s.pipeline_id
        WHERE s.pipeline_id = $1 AND s.kind = 'open' AND s.archived_at IS NULL AND p.archived_at IS NULL
        ORDER BY s.position LIMIT 1`,
      [pipelineId],
    );
    if (!rows[0])
      throw validation("Pipeline not found", [
        { field: "pipeline_id", code: "not_found", message: "Choose an active pipeline" },
      ]);
    stageId = rows[0].id;
  }

  const id = newId();
  const number = await nextNumber(tx, ctx.orgId, "deal", "DL");
  // Currency: as entered, else the customer's billing currency, else the organization's base currency.
  const { rows: cur } = await tx.query(
    `SELECT coalesce(c.default_currency, o.default_currency) AS currency
       FROM organizations o LEFT JOIN companies c ON c.id = $1 WHERE o.id = app_current_org()`,
    [input.company_id],
  );
  const currency: string = input.currency ?? cur[0].currency;
  if (!isSupportedCurrency(currency))
    throw validation("Unsupported currency", [
      { field: "currency", code: "unsupported_currency", message: `Currency ${currency} is not supported` },
    ]);
  const value =
    normalizeMoney(input.value, "value", currency) ??
    new Decimal(0).toFixed(getCurrency(currency).minorUnits);
  await tx.query(
    `INSERT INTO deals (id, organization_id, number, name, company_id, primary_contact_id, pipeline_id, stage_id, value, currency,
       expected_close_date, source, description, competitor, lead_id, owner_member_id, stage_entered_at, created_by, updated_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$18)`,
    [
      id,
      ctx.orgId,
      number,
      input.name,
      input.company_id,
      input.primary_contact_id ?? null,
      pipelineId,
      stageId,
      value,
      currency,
      input.expected_close_date ?? null,
      input.source ?? null,
      input.description ?? null,
      input.competitor ?? null,
      input.lead_id ?? null,
      ownerId,
      now,
      ctx.userId,
    ],
  );
  await tx.query(
    "INSERT INTO deal_stage_history (id, organization_id, deal_id, from_stage_id, to_stage_id, changed_by, changed_at) VALUES ($1,$2,$3,NULL,$4,$5,$6)",
    [newId(), ctx.orgId, id, stageId, ctx.userId, now],
  );
  if (input.tags?.length) await setTags(tx, ctx.orgId, "deal", id, input.tags);
  const { tags: _t, ...audited } = input;
  await writeAudit(tx, ctx, {
    action: "deal.created",
    entityType: "deal",
    entityId: id,
    changes: { ...audited, number, value, stage_id: stageId },
  });
  await enqueueEvent(tx, ctx, {
    type: "deal.created",
    subjectType: "deal",
    subjectId: id,
    data: {
      deal_id: id,
      number,
      company_id: input.company_id,
      value,
      currency,
      stage_id: stageId,
      owner_member_id: ownerId,
    },
  });
  return id;
}

export interface DealListQuery {
  q?: string;
  pipeline_id?: string;
  stage_id?: string;
  status?: string;
  company_id?: string;
  owner_member_id?: string;
  tag?: string;
  close_from?: string;
  close_to?: string;
  archived?: boolean;
  limit: number;
  cursor?: string;
}

export class DealService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  async list(ctx: RequestContext, query: DealListQuery) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      const owners = await ownersFor(tx, grants, ctx.memberId, "deal:read");
      const params: unknown[] = [];
      const where = [ownerFilter(owners, "d.owner_member_id", params)];
      where.push(query.archived ? "d.archived_at IS NOT NULL" : "d.archived_at IS NULL");
      if (query.q) {
        params.push(likePattern(query.q));
        where.push(
          `(d.name ILIKE $${params.length} OR d.number ILIKE $${params.length} OR co.name ILIKE $${params.length})`,
        );
      }
      for (const col of ["pipeline_id", "stage_id", "status", "company_id", "owner_member_id"] as const) {
        if (query[col]) {
          params.push(query[col]);
          where.push(`d.${col} = $${params.length}`);
        }
      }
      if (query.close_from) {
        params.push(query.close_from);
        where.push(`d.expected_close_date >= $${params.length}`);
      }
      if (query.close_to) {
        params.push(query.close_to);
        where.push(`d.expected_close_date <= $${params.length}`);
      }
      where.push(tagFilter(query.tag, "deal", "d", params));
      where.push(cursorFilter(decodeCursor(query.cursor), "d", params));
      params.push(query.limit + 1);
      const { rows } = await tx.query(
        `SELECT ${DEAL_COLUMNS} FROM ${DEAL_FROM} WHERE ${where.join(" AND ")}
          ORDER BY d.created_at DESC, d.id DESC LIMIT $${params.length}`,
        params,
      );
      const page = toPage(rows, query.limit);
      return { ...page, items: await withTags(tx, "deal", page.items) };
    });
  }

  /**
   * Kanban board: every active stage of the pipeline with the caller's visible deals and per-stage
   * totals (count, value, probability-weighted value). Sums are computed by PostgreSQL NUMERIC.
   */
  async board(
    ctx: RequestContext,
    pipelineId: string,
    opts: { owner_member_id?: string; per_stage: number },
  ) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      const owners = await ownersFor(tx, grants, ctx.memberId, "deal:read");
      const { rows: pipelines } = await tx.query("SELECT id, name, is_default FROM pipelines WHERE id = $1", [
        pipelineId,
      ]);
      if (!pipelines[0]) throw notFound("Pipeline");
      const params: unknown[] = [pipelineId];
      const filter = [ownerFilter(owners, "d.owner_member_id", params)];
      if (opts.owner_member_id) {
        params.push(opts.owner_member_id);
        filter.push(`d.owner_member_id = $${params.length}`);
      }
      const { rows: stages } = await tx.query(
        `SELECT s.id, s.name, s.kind, s.position, s.probability::text AS probability,
                count(d.id)::int AS deal_count
           FROM pipeline_stages s
           LEFT JOIN deals d ON d.stage_id = s.id AND d.archived_at IS NULL AND ${filter.join(" AND ")}
          WHERE s.pipeline_id = $1 AND s.archived_at IS NULL
          GROUP BY s.id ORDER BY s.position`,
        params,
      );
      // Values are totalled per currency and never added across currencies. The weighted value is
      // rounded to the currency's minor units.
      const { rows: totals } = await tx.query(
        `SELECT d.stage_id, d.currency, sum(d.value)::text AS value,
                round(sum(d.value * s.probability / 100), app_currency_minor_units(d.currency))::text AS weighted_value
           FROM deals d JOIN pipeline_stages s ON s.id = d.stage_id
          WHERE d.pipeline_id = $1 AND d.archived_at IS NULL AND ${filter.join(" AND ")}
          GROUP BY d.stage_id, d.currency ORDER BY d.currency`,
        params,
      );
      params.push(opts.per_stage);
      const { rows: deals } = await tx.query(
        `SELECT * FROM (
           SELECT ${DEAL_COLUMNS}, row_number() OVER (PARTITION BY d.stage_id ORDER BY d.stage_entered_at DESC, d.id) AS rn
             FROM ${DEAL_FROM}
            WHERE d.pipeline_id = $1 AND d.archived_at IS NULL AND ${filter.join(" AND ")}
         ) x WHERE rn <= $${params.length}`,
        params,
      );
      return {
        pipeline: pipelines[0],
        stages: stages.map((s) => ({
          ...s,
          totals: totals
            .filter((t) => t.stage_id === s.id)
            .map((t) => ({ currency: t.currency, value: t.value, weighted_value: t.weighted_value })),
          deals: deals.filter((d) => d.stage_id === s.id).map(({ rn: _rn, ...d }) => d),
        })),
      };
    });
  }

  async get(ctx: RequestContext, id: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      const owners = await ownersFor(tx, grants, ctx.memberId, "deal:read");
      const deal = await loadDeal(tx, id);
      assertReadable(owners, deal.owner_member_id, "Deal");
      return (await withTags(tx, "deal", [deal]))[0];
    });
  }

  async create(ctx: RequestContext, input: DealInput) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      grants.require("deal:write");
      const id = await insertDeal(tx, ctx, grants, input, this.clock.now());
      return (await withTags(tx, "deal", [await loadDeal(tx, id)]))[0];
    });
  }

  /** Edits fields; stage and status change only through `move`. */
  async update(
    ctx: RequestContext,
    id: string,
    patch: Partial<Omit<DealInput, "pipeline_id" | "stage_id" | "lead_id">>,
  ) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      const owners = await ownersFor(tx, grants, ctx.memberId, "deal:read");
      const before = await loadDeal(tx, id, true);
      assertReadable(owners, before.owner_member_id, "Deal");
      await assertWritable(tx, grants, ctx.memberId, "deal:write", before.owner_member_id);
      const { tags, ...fields } = patch;
      if (fields.currency !== undefined && !isSupportedCurrency(fields.currency))
        throw validation("Unsupported currency", [
          {
            field: "currency",
            code: "unsupported_currency",
            message: `Currency ${fields.currency} is not supported`,
          },
        ]);
      if (fields.value !== undefined)
        fields.value = normalizeMoney(fields.value, "value", fields.currency ?? before.currency);
      if (before.status === "won" && fields.value !== undefined && new Decimal(fields.value).lte(0))
        throw validation("A won deal must keep a value above zero");
      if (fields.company_id !== undefined || fields.primary_contact_id !== undefined)
        await assertDealLinks(
          tx,
          fields.company_id ?? before.company_id,
          fields.primary_contact_id === undefined ? before.primary_contact_id : fields.primary_contact_id,
        );
      if (fields.owner_member_id && fields.owner_member_id !== before.owner_member_id)
        await assertAssignableOwner(tx, grants, ctx.memberId, "deal:write", fields.owner_member_id);
      const changes = diff(before, fields);
      if (Object.keys(changes).length) {
        const set = setClause(changes, ctx.userId);
        await tx.query(`UPDATE deals SET ${set.sql} WHERE id = $1`, [id, ...set.values]);
        await writeAudit(tx, ctx, { action: "deal.updated", entityType: "deal", entityId: id, changes });
        if (changes.owner_member_id)
          await enqueueEvent(tx, ctx, {
            type: "deal.assigned",
            subjectType: "deal",
            subjectId: id,
            data: { deal_id: id, from: changes.owner_member_id.from, to: changes.owner_member_id.to },
          });
      }
      if (tags) await setTags(tx, ctx.orgId, "deal", id, tags);
      return (await withTags(tx, "deal", [await loadDeal(tx, id)]))[0];
    });
  }

  /**
   * Move a deal to a stage (Kanban drag, or won/lost). Rules:
   *  - the stage must belong to the deal's pipeline;
   *  - a won stage needs a value above zero (the company is mandatory on every deal);
   *  - a lost stage needs a lost reason;
   *  - moving a closed deal back to an open stage reopens it.
   * Every move writes stage history, audit and an outbox event.
   */
  async move(ctx: RequestContext, id: string, input: { stage_id: string; lost_reason?: string }) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      const owners = await ownersFor(tx, grants, ctx.memberId, "deal:read");
      const deal = await loadDeal(tx, id, true);
      assertReadable(owners, deal.owner_member_id, "Deal");
      await assertWritable(tx, grants, ctx.memberId, "deal:write", deal.owner_member_id);
      if (deal.archived_at)
        throw new AppError("invalid_state_transition", "Restore the deal before moving it");
      const stage = await loadStage(tx, input.stage_id);
      if (stage.pipeline_id !== deal.pipeline_id || stage.archived_at)
        throw validation("The stage is not part of this deal's pipeline", [
          { field: "stage_id", code: "pipeline_mismatch", message: "Choose a stage of this pipeline" },
        ]);
      if (stage.id === deal.stage_id) return deal;

      const now = this.clock.now();
      let status: "open" | "won" | "lost" = "open";
      let lostReason: string | null = null;
      if (stage.kind === "won") {
        if (new Decimal(deal.value).lte(0))
          throw validation("Enter the deal value before marking it won", [
            { field: "value", code: "required", message: "A won deal needs a value above zero" },
          ]);
        status = "won";
      } else if (stage.kind === "lost") {
        lostReason = input.lost_reason?.trim() || null;
        if (!lostReason)
          throw validation("Give a reason for losing the deal", [
            { field: "lost_reason", code: "required", message: "Enter why the deal was lost" },
          ]);
        status = "lost";
      }
      await tx.query(
        `UPDATE deals SET stage_id = $2, status = $3, stage_entered_at = $4,
                won_at = CASE WHEN $3 = 'won' THEN $4::timestamptz ELSE NULL END,
                lost_at = CASE WHEN $3 = 'lost' THEN $4::timestamptz ELSE NULL END,
                lost_reason = $5, updated_by = $6
          WHERE id = $1`,
        [id, stage.id, status, now, lostReason, ctx.userId],
      );
      await tx.query(
        "INSERT INTO deal_stage_history (id, organization_id, deal_id, from_stage_id, to_stage_id, changed_by, changed_at) VALUES ($1,$2,$3,$4,$5,$6,$7)",
        [newId(), ctx.orgId, id, deal.stage_id, stage.id, ctx.userId, now],
      );
      // Winning business turns a prospect into a customer account.
      if (status === "won")
        await tx.query(
          "UPDATE companies SET account_type = 'customer', updated_by = $2 WHERE id = $1 AND account_type = 'prospect'",
          [deal.company_id, ctx.userId],
        );

      const changes = {
        stage_id: { from: deal.stage_id, to: stage.id },
        status: { from: deal.status, to: status },
      };
      await writeAudit(tx, ctx, {
        action: "deal.stage_changed",
        entityType: "deal",
        entityId: id,
        changes,
        reason: lostReason,
      });
      const base = {
        deal_id: id,
        number: deal.number,
        company_id: deal.company_id,
        value: deal.value,
        currency: deal.currency,
      };
      await enqueueEvent(tx, ctx, {
        type: "deal.stage_changed",
        subjectType: "deal",
        subjectId: id,
        data: { ...base, from_stage_id: deal.stage_id, to_stage_id: stage.id, status },
      });
      if (status === "won" && deal.status !== "won")
        await enqueueEvent(tx, ctx, {
          type: "deal.won",
          subjectType: "deal",
          subjectId: id,
          data: { ...base, won_at: now.toISOString() },
        });
      if (status === "lost" && deal.status !== "lost")
        await enqueueEvent(tx, ctx, {
          type: "deal.lost",
          subjectType: "deal",
          subjectId: id,
          data: { ...base, lost_reason: lostReason },
        });
      return (await withTags(tx, "deal", [await loadDeal(tx, id)]))[0];
    });
  }

  async history(ctx: RequestContext, id: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      const owners = await ownersFor(tx, grants, ctx.memberId, "deal:read");
      const deal = await loadDeal(tx, id);
      assertReadable(owners, deal.owner_member_id, "Deal");
      const { rows } = await tx.query(
        `SELECT h.id, h.from_stage_id, fs.name AS from_stage_name, h.to_stage_id, ts.name AS to_stage_name, h.changed_by,
                u.name AS changed_by_name, h.changed_at
           FROM deal_stage_history h
           LEFT JOIN pipeline_stages fs ON fs.id = h.from_stage_id
           JOIN pipeline_stages ts ON ts.id = h.to_stage_id
           LEFT JOIN users u ON u.id = h.changed_by
          WHERE h.deal_id = $1 ORDER BY h.changed_at, h.id`,
        [id],
      );
      return rows;
    });
  }

  async setArchived(ctx: RequestContext, id: string, archived: boolean) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      const owners = await ownersFor(tx, grants, ctx.memberId, "deal:read");
      const deal = await loadDeal(tx, id, true);
      assertReadable(owners, deal.owner_member_id, "Deal");
      await assertWritable(tx, grants, ctx.memberId, "deal:write", deal.owner_member_id);
      await tx.query(
        `UPDATE deals SET archived_at = ${archived ? "now()" : "NULL"}, updated_by = $2 WHERE id = $1`,
        [id, ctx.userId],
      );
      await writeAudit(tx, ctx, {
        action: archived ? "deal.archived" : "deal.restored",
        entityType: "deal",
        entityId: id,
      });
      return loadDeal(tx, id);
    });
  }
}
