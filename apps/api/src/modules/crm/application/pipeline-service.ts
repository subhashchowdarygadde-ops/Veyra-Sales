import { writeAudit } from "../../../shared/audit.js";
import type { RequestContext } from "../../../shared/context.js";
import { isUniqueViolation, withTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, conflict, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { loadGrants } from "../../organization/index.js";

export type StageKind = "open" | "won" | "lost";

export interface StageInput {
  name: string;
  probability: number;
  kind: StageKind;
}

/** Seeded into every new organization (and lazily into older ones that have no pipeline yet). */
export const DEFAULT_PIPELINE: { name: string; stages: StageInput[] } = {
  name: "New Business",
  stages: [
    { name: "Qualification", probability: 10, kind: "open" },
    { name: "Discovery", probability: 25, kind: "open" },
    { name: "Proposal", probability: 50, kind: "open" },
    { name: "Negotiation", probability: 75, kind: "open" },
    { name: "Closed Won", probability: 100, kind: "won" },
    { name: "Closed Lost", probability: 0, kind: "lost" },
  ],
};

/**
 * Pipeline rules: a pipeline has at least one open stage, exactly one won stage and exactly one
 * lost stage. Won stages are 100% probable and lost stages 0% (also enforced by the database).
 */
export function validateStages(stages: StageInput[]): void {
  const count = (k: StageKind) => stages.filter((s) => s.kind === k).length;
  const problems: string[] = [];
  if (count("open") < 1) problems.push("at least one open stage");
  if (count("won") !== 1) problems.push("exactly one won stage");
  if (count("lost") !== 1) problems.push("exactly one lost stage");
  if (problems.length)
    throw validation(`A pipeline needs ${problems.join(", ")}`, [
      { field: "stages", code: "invalid_stages", message: problems.join(", ") },
    ]);
  for (const s of stages) {
    if (s.kind === "won" && s.probability !== 100) throw validation("A won stage must have 100% probability");
    if (s.kind === "lost" && s.probability !== 0) throw validation("A lost stage must have 0% probability");
  }
  const names = new Set(stages.map((s) => s.name.toLowerCase()));
  if (names.size !== stages.length) throw validation("Stage names must be unique within a pipeline");
}

async function insertPipeline(
  tx: Tx,
  orgId: string,
  input: { name: string; stages: StageInput[]; is_default: boolean },
): Promise<string> {
  const id = newId();
  await tx.query(
    "INSERT INTO pipelines (id, organization_id, name, is_default, position) VALUES ($1, $2, $3, $4, (SELECT count(*) FROM pipelines))",
    [id, orgId, input.name, input.is_default],
  );
  // Open stages first (in the given order), then won, then lost: the board reads left to right.
  const ordered = [
    ...input.stages.filter((s) => s.kind === "open"),
    ...input.stages.filter((s) => s.kind === "won"),
    ...input.stages.filter((s) => s.kind === "lost"),
  ];
  for (const [position, s] of ordered.entries()) {
    await tx.query(
      `INSERT INTO pipeline_stages (id, organization_id, pipeline_id, name, position, probability, kind)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [newId(), orgId, id, s.name, (position + 1) * 10, s.probability, s.kind],
    );
  }
  return id;
}

/** Tenant initializer: runs inside the organization-creation transaction. */
export async function seedDefaultPipeline(tx: Tx, orgId: string): Promise<void> {
  await insertPipeline(tx, orgId, { ...DEFAULT_PIPELINE, is_default: true });
}

/** Returns the default pipeline id, creating the standard one for organizations that predate it. */
export async function ensureDefaultPipeline(tx: Tx, orgId: string): Promise<string> {
  const { rows } = await tx.query<{ id: string }>(
    "SELECT id FROM pipelines WHERE is_default AND archived_at IS NULL LIMIT 1",
  );
  if (rows[0]) return rows[0].id;
  const any = await tx.query<{ id: string }>(
    "SELECT id FROM pipelines WHERE archived_at IS NULL ORDER BY position LIMIT 1",
  );
  if (any.rows[0]) {
    await tx.query("UPDATE pipelines SET is_default = true WHERE id = $1", [any.rows[0].id]);
    return any.rows[0].id;
  }
  return insertPipeline(tx, orgId, { ...DEFAULT_PIPELINE, is_default: true });
}

export interface StageRow {
  id: string;
  pipeline_id: string;
  name: string;
  position: number;
  probability: string;
  kind: StageKind;
  archived_at: Date | null;
}

export async function loadStage(tx: Tx, stageId: string): Promise<StageRow> {
  const { rows } = await tx.query<StageRow>(
    "SELECT id, pipeline_id, name, position, probability, kind, archived_at FROM pipeline_stages WHERE id = $1",
    [stageId],
  );
  if (!rows[0]) throw notFound("Stage");
  return rows[0];
}

export async function listPipelines(tx: Tx, onlyId?: string) {
  const { rows } = await tx.query(
    `SELECT p.id, p.name, p.is_default, p.position, p.archived_at,
            coalesce(json_agg(json_build_object(
              'id', s.id, 'name', s.name, 'position', s.position, 'probability', s.probability::text,
              'kind', s.kind) ORDER BY s.position) FILTER (WHERE s.id IS NOT NULL), '[]') AS stages
       FROM pipelines p
       LEFT JOIN pipeline_stages s ON s.pipeline_id = p.id AND s.archived_at IS NULL
      WHERE ($1::uuid IS NULL OR p.id = $1) AND ($1::uuid IS NOT NULL OR p.archived_at IS NULL)
      GROUP BY p.id ORDER BY p.position, p.name`,
    [onlyId ?? null],
  );
  return rows;
}

export class PipelineService {
  constructor(private readonly db: Db) {}

  /** Any member who can read deals can read pipelines (the board needs them). */
  async list(ctx: RequestContext) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("deal:read");
      await ensureDefaultPipeline(tx, ctx.orgId);
      return listPipelines(tx);
    });
  }

  async create(ctx: RequestContext, input: { name: string; stages: StageInput[]; is_default?: boolean }) {
    validateStages(input.stages);
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("pipeline:manage");
      await ensureDefaultPipeline(tx, ctx.orgId);
      if (input.is_default) await tx.query("UPDATE pipelines SET is_default = false WHERE is_default");
      let id: string;
      try {
        id = await insertPipeline(tx, ctx.orgId, { ...input, is_default: input.is_default ?? false });
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict("A pipeline with this name already exists");
        throw err;
      }
      await writeAudit(tx, ctx, {
        action: "pipeline.created",
        entityType: "pipeline",
        entityId: id,
        changes: input,
      });
      return (await listPipelines(tx, id))[0];
    });
  }

  async update(ctx: RequestContext, id: string, patch: { name?: string; is_default?: boolean }) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("pipeline:manage");
      const { rows } = await tx.query(
        "SELECT id, name, is_default, archived_at FROM pipelines WHERE id = $1 FOR UPDATE",
        [id],
      );
      const before = rows[0];
      if (!before) throw notFound("Pipeline");
      if (patch.is_default === false && before.is_default)
        throw validation("Make another pipeline the default instead");
      try {
        if (patch.name !== undefined)
          await tx.query("UPDATE pipelines SET name = $2 WHERE id = $1", [id, patch.name]);
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict("A pipeline with this name already exists");
        throw err;
      }
      if (patch.is_default && !before.is_default) {
        if (before.archived_at)
          throw new AppError("invalid_state_transition", "An archived pipeline cannot be the default");
        await tx.query("UPDATE pipelines SET is_default = false WHERE is_default");
        await tx.query("UPDATE pipelines SET is_default = true WHERE id = $1", [id]);
      }
      await writeAudit(tx, ctx, {
        action: "pipeline.updated",
        entityType: "pipeline",
        entityId: id,
        changes: patch,
      });
      return (await listPipelines(tx, id))[0];
    });
  }

  async addStage(
    ctx: RequestContext,
    pipelineId: string,
    input: { name: string; probability: number; position?: number },
  ) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("pipeline:manage");
      const { rows } = await tx.query("SELECT id FROM pipelines WHERE id = $1 FOR UPDATE", [pipelineId]);
      if (!rows[0]) throw notFound("Pipeline");
      if (input.probability >= 100) throw validation("Open stages must be below 100% probability");
      const dup = await tx.query(
        "SELECT 1 FROM pipeline_stages WHERE pipeline_id = $1 AND lower(name) = lower($2) AND archived_at IS NULL",
        [pipelineId, input.name],
      );
      if (dup.rows[0]) throw conflict("A stage with this name already exists in this pipeline");
      // Default position: after the last open stage, before won/lost.
      const { rows: pos } = await tx.query<{ p: number }>(
        "SELECT coalesce(max(position), 0) + 5 AS p FROM pipeline_stages WHERE pipeline_id = $1 AND kind = 'open' AND archived_at IS NULL",
        [pipelineId],
      );
      const id = newId();
      await tx.query(
        `INSERT INTO pipeline_stages (id, organization_id, pipeline_id, name, position, probability, kind)
         VALUES ($1, $2, $3, $4, $5, $6, 'open')`,
        [id, ctx.orgId, pipelineId, input.name, input.position ?? pos[0]!.p, input.probability],
      );
      await writeAudit(tx, ctx, {
        action: "pipeline.stage_added",
        entityType: "pipeline",
        entityId: pipelineId,
        changes: { stage_id: id, ...input },
      });
      return (await listPipelines(tx, pipelineId))[0];
    });
  }

  async updateStage(
    ctx: RequestContext,
    stageId: string,
    patch: { name?: string; probability?: number; position?: number },
  ) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("pipeline:manage");
      const stage = await loadStage(tx, stageId);
      if (patch.probability !== undefined && stage.kind !== "open")
        throw validation("Won and lost stage probabilities are fixed at 100% and 0%");
      if (patch.probability !== undefined && patch.probability >= 100)
        throw validation("Open stages must be below 100% probability");
      await tx.query(
        `UPDATE pipeline_stages SET name = coalesce($2, name), probability = coalesce($3, probability),
                position = coalesce($4, position) WHERE id = $1`,
        [stageId, patch.name ?? null, patch.probability ?? null, patch.position ?? null],
      );
      await writeAudit(tx, ctx, {
        action: "pipeline.stage_updated",
        entityType: "pipeline",
        entityId: stage.pipeline_id,
        changes: { stage_id: stageId, ...patch },
      });
      return (await listPipelines(tx, stage.pipeline_id))[0];
    });
  }

  /** Only empty open stages can be archived; won/lost stages are structural. */
  async archiveStage(ctx: RequestContext, stageId: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("pipeline:manage");
      const stage = await loadStage(tx, stageId);
      if (stage.kind !== "open")
        throw new AppError("invalid_state_transition", "Won and lost stages cannot be removed");
      const { rows } = await tx.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM deals WHERE stage_id = $1 AND archived_at IS NULL",
        [stageId],
      );
      if (rows[0]!.n > 0) throw conflict(`Move the ${rows[0]!.n} deal(s) out of this stage first`);
      const { rows: open } = await tx.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM pipeline_stages WHERE pipeline_id = $1 AND kind = 'open' AND archived_at IS NULL",
        [stage.pipeline_id],
      );
      if (open[0]!.n <= 1) throw validation("A pipeline needs at least one open stage");
      await tx.query("UPDATE pipeline_stages SET archived_at = now() WHERE id = $1", [stageId]);
      await writeAudit(tx, ctx, {
        action: "pipeline.stage_archived",
        entityType: "pipeline",
        entityId: stage.pipeline_id,
        changes: { stage_id: stageId },
      });
      return (await listPipelines(tx, stage.pipeline_id))[0];
    });
  }
}
