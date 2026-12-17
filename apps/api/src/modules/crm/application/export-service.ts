import { writeAudit } from "../../../shared/audit.js";
import type { RequestContext } from "../../../shared/context.js";
import { withTenant, type Db } from "../../../shared/db.js";
import { validation } from "../../../shared/errors.js";
import { loadGrants } from "../../organization/index.js";
import { ownerFilter, ownersFor } from "./common.js";
import { toCsv } from "../../../shared/csv.js";

export type ExportEntity = "leads" | "companies" | "contacts" | "deals";

const MAX_EXPORT_ROWS = 50_000;

const EXPORTS: Record<ExportEntity, { permission: string; owner: string; columns: string[]; sql: string }> = {
  leads: {
    permission: "lead:read",
    owner: "l.owner_member_id",
    columns: [
      "number",
      "first_name",
      "last_name",
      "company_name",
      "email",
      "phone",
      "job_title",
      "source",
      "status",
      "city",
      "country",
      "region_code",
      "score",
      "owner",
      "next_follow_up_at",
      "created_at",
      "tags",
    ],
    sql: `SELECT l.number, l.first_name, l.last_name, l.company_name, l.email, l.phone, l.job_title, l.source, l.status,
                 l.city, l.country, l.region_code, l.score, u.name AS owner, l.next_follow_up_at, l.created_at, {tags} AS tags
            FROM leads l JOIN organization_members m ON m.id = l.owner_member_id JOIN users u ON u.id = m.user_id
           WHERE l.archived_at IS NULL AND {scope} ORDER BY l.created_at`,
  },
  companies: {
    permission: "company:read",
    owner: "c.owner_member_id",
    columns: [
      "name",
      "legal_name",
      "tax_status",
      "tax_id_type",
      "tax_id",
      "country",
      "region_code",
      "industry",
      "website",
      "account_type",
      "status",
      "payment_terms_days",
      "credit_limit",
      "owner",
      "created_at",
      "tags",
    ],
    sql: `SELECT c.name, c.legal_name, c.tax_status, c.tax_id_type, c.tax_id, c.country, c.region_code, c.industry, c.website,
                 c.account_type, c.status, c.payment_terms_days, c.credit_limit, u.name AS owner, c.created_at, {tags} AS tags
            FROM companies c JOIN organization_members m ON m.id = c.owner_member_id JOIN users u ON u.id = m.user_id
           WHERE c.archived_at IS NULL AND {scope} ORDER BY c.name`,
  },
  contacts: {
    permission: "contact:read",
    owner: "ct.owner_member_id",
    columns: [
      "first_name",
      "last_name",
      "email",
      "phone",
      "job_title",
      "department",
      "company",
      "is_primary",
      "owner",
      "created_at",
      "tags",
    ],
    sql: `SELECT ct.first_name, ct.last_name, ct.email, ct.phone, ct.job_title, ct.department, co.name AS company,
                 ct.is_primary, u.name AS owner, ct.created_at, {tags} AS tags
            FROM contacts ct LEFT JOIN companies co ON co.id = ct.company_id
            JOIN organization_members m ON m.id = ct.owner_member_id JOIN users u ON u.id = m.user_id
           WHERE ct.archived_at IS NULL AND {scope} ORDER BY ct.first_name`,
  },
  deals: {
    permission: "deal:read",
    owner: "d.owner_member_id",
    columns: [
      "number",
      "name",
      "company",
      "pipeline",
      "stage",
      "status",
      "value",
      "currency",
      "expected_close_date",
      "owner",
      "won_at",
      "lost_at",
      "lost_reason",
      "created_at",
      "tags",
    ],
    sql: `SELECT d.number, d.name, co.name AS company, p.name AS pipeline, s.name AS stage, d.status, d.value, d.currency,
                 d.expected_close_date, u.name AS owner, d.won_at, d.lost_at, d.lost_reason, d.created_at, {tags} AS tags
            FROM deals d JOIN companies co ON co.id = d.company_id JOIN pipelines p ON p.id = d.pipeline_id
            JOIN pipeline_stages s ON s.id = d.stage_id
            JOIN organization_members m ON m.id = d.owner_member_id JOIN users u ON u.id = m.user_id
           WHERE d.archived_at IS NULL AND {scope} ORDER BY d.created_at`,
  },
};

const TAG_TYPE: Record<ExportEntity, string> = {
  leads: "lead",
  companies: "company",
  contacts: "contact",
  deals: "deal",
};

export class ExportService {
  constructor(private readonly db: Db) {}

  /** CSV of the records the caller can see (record scope applies), with formula-injection protection. */
  async export(
    ctx: RequestContext,
    entity: ExportEntity,
  ): Promise<{ filename: string; csv: string; rows: number }> {
    const spec = EXPORTS[entity];
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      grants.require("crm:export");
      const owners = await ownersFor(tx, grants, ctx.memberId, spec.permission);
      const params: unknown[] = [];
      const scope = ownerFilter(owners, spec.owner, params);
      const alias = spec.owner.split(".")[0]!;
      params.push(TAG_TYPE[entity]);
      const tags = `(SELECT string_agg(t.name::text, '; ' ORDER BY t.name) FROM entity_tags et JOIN tags t ON t.id = et.tag_id
                      WHERE et.entity_type = $${params.length} AND et.entity_id = ${alias}.id)`;
      params.push(MAX_EXPORT_ROWS + 1);
      const { rows } = await tx.query(
        `${spec.sql.replace("{scope}", scope).replace("{tags}", tags)} LIMIT $${params.length}`,
        params,
      );
      if (rows.length > MAX_EXPORT_ROWS)
        throw validation(`Exports are limited to ${MAX_EXPORT_ROWS} rows; filter the list first`);
      await writeAudit(tx, ctx, {
        action: `${TAG_TYPE[entity]}.exported`,
        entityType: TAG_TYPE[entity],
        entityId: null,
        changes: { rows: rows.length },
      });
      const date = new Date().toISOString().slice(0, 10);
      return { filename: `${entity}-${date}.csv`, csv: toCsv(spec.columns, rows), rows: rows.length };
    });
  }
}
