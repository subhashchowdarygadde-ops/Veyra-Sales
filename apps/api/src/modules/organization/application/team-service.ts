import { writeAudit } from "../../../shared/audit.js";
import type { RequestContext } from "../../../shared/context.js";
import { isUniqueViolation, withTenant, type Db, type Tx } from "../../../shared/db.js";
import { conflict, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { loadGrants } from "./authorization.js";

export class TeamService {
  constructor(private readonly db: Db) {}

  async list(ctx: RequestContext) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("team:read");
      return listTeams(tx);
    });
  }

  async create(ctx: RequestContext, input: { name: string }) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("team:manage");
      const id = newId();
      try {
        await tx.query("INSERT INTO teams (id, organization_id, name, created_by) VALUES ($1, $2, $3, $4)", [
          id,
          ctx.orgId,
          input.name,
          ctx.userId,
        ]);
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict("A team with this name already exists");
        throw err;
      }
      await writeAudit(tx, ctx, { action: "team.created", entityType: "team", entityId: id, changes: input });
      return (await listTeams(tx, id))[0];
    });
  }

  /** Replace a team's membership. `members` lists member ids with an optional manager flag. */
  async setMembers(
    ctx: RequestContext,
    teamId: string,
    members: { member_id: string; is_manager: boolean }[],
  ) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("team:manage");
      const { rows } = await tx.query("SELECT id FROM teams WHERE id = $1 FOR UPDATE", [teamId]);
      if (!rows[0]) throw notFound("Team");
      const ids = [...new Set(members.map((m) => m.member_id))];
      if (ids.length) {
        const { rows: found } = await tx.query(
          "SELECT id FROM organization_members WHERE id = ANY($1::uuid[])",
          [ids],
        );
        if (found.length !== ids.length) throw validation("One or more members do not exist");
      }
      await tx.query("DELETE FROM team_members WHERE team_id = $1", [teamId]);
      for (const m of members) {
        await tx.query(
          "INSERT INTO team_members (organization_id, team_id, member_id, is_manager) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING",
          [ctx.orgId, teamId, m.member_id, m.is_manager],
        );
      }
      await writeAudit(tx, ctx, {
        action: "team.members_set",
        entityType: "team",
        entityId: teamId,
        changes: { members },
      });
      return (await listTeams(tx, teamId))[0];
    });
  }
}

async function listTeams(tx: Tx, onlyId?: string) {
  const { rows } = await tx.query(
    `SELECT t.id, t.name, t.created_at,
            coalesce(json_agg(json_build_object('member_id', tm.member_id, 'is_manager', tm.is_manager))
                     FILTER (WHERE tm.member_id IS NOT NULL), '[]') AS members
       FROM teams t LEFT JOIN team_members tm ON tm.team_id = t.id
      WHERE ($1::uuid IS NULL OR t.id = $1)
      GROUP BY t.id ORDER BY t.name`,
    [onlyId ?? null],
  );
  return rows;
}
