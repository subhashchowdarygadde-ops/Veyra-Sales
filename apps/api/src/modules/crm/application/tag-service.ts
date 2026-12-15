import type { RequestContext } from "../../../shared/context.js";
import { withTenant, type Db } from "../../../shared/db.js";

export class TagService {
  constructor(private readonly db: Db) {}

  /** Tag names with usage counts. Tags are labels, not records: any member may list them. */
  async list(ctx: RequestContext) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { rows } = await tx.query(
        `SELECT t.id, t.name, count(et.tag_id)::int AS usage
           FROM tags t LEFT JOIN entity_tags et ON et.tag_id = t.id
          GROUP BY t.id ORDER BY t.name`,
      );
      return rows;
    });
  }
}
