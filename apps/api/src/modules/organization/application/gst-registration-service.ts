import { validateGstin } from "@veyra-sales/money";
import { writeAudit } from "../../../shared/audit.js";
import type { RequestContext } from "../../../shared/context.js";
import { isUniqueViolation, withTenant, type Db } from "../../../shared/db.js";
import { conflict, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { loadGrants } from "./authorization.js";

export interface GstRegistrationInput {
  gstin: string;
  legal_name: string;
  trade_name?: string | null;
  address_line1: string;
  address_line2?: string | null;
  city: string;
  postal_code: string;
  is_default?: boolean;
}

const COLUMNS =
  "id, gstin, state_code, legal_name, trade_name, address_line1, address_line2, city, postal_code, is_default, status, created_at";

/** The organization's own GST registrations (one per state). Invoices are issued under one. */
export class GstRegistrationService {
  constructor(private readonly db: Db) {}

  async list(ctx: RequestContext) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("org:read");
      return (await tx.query(`SELECT ${COLUMNS} FROM gst_registrations ORDER BY is_default DESC, gstin`))
        .rows;
    });
  }

  async create(ctx: RequestContext, input: GstRegistrationInput) {
    const gstin = input.gstin.trim().toUpperCase();
    const check = validateGstin(gstin);
    if (!check.valid) {
      throw validation("Invalid GSTIN", [
        { field: "gstin", code: `gstin_${check.reason}`, message: `GSTIN failed ${check.reason} validation` },
      ]);
    }
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("org:manage");
      const { rows: existing } = await tx.query("SELECT count(*)::int AS n FROM gst_registrations");
      const makeDefault = input.is_default ?? existing[0].n === 0;
      if (makeDefault) await tx.query("UPDATE gst_registrations SET is_default = false WHERE is_default");
      const id = newId();
      try {
        const { rows } = await tx.query(
          `INSERT INTO gst_registrations (id, organization_id, gstin, state_code, legal_name, trade_name, address_line1, address_line2, city, postal_code, is_default, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING ${COLUMNS}`,
          [
            id,
            ctx.orgId,
            gstin,
            check.stateCode,
            input.legal_name,
            input.trade_name ?? null,
            input.address_line1,
            input.address_line2 ?? null,
            input.city,
            input.postal_code,
            makeDefault,
            ctx.userId,
          ],
        );
        await writeAudit(tx, ctx, {
          action: "gst_registration.created",
          entityType: "gst_registration",
          entityId: id,
          changes: { gstin },
        });
        return rows[0];
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict("This GSTIN is already registered for the organization");
        throw err;
      }
    });
  }

  async setDefault(ctx: RequestContext, id: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("org:manage");
      const { rows } = await tx.query(
        "SELECT id FROM gst_registrations WHERE id = $1 AND status = 'active'",
        [id],
      );
      if (!rows[0]) throw notFound("GST registration");
      await tx.query("UPDATE gst_registrations SET is_default = false WHERE is_default");
      await tx.query("UPDATE gst_registrations SET is_default = true, updated_by = $2 WHERE id = $1", [
        id,
        ctx.userId,
      ]);
      await writeAudit(tx, ctx, {
        action: "gst_registration.default_set",
        entityType: "gst_registration",
        entityId: id,
      });
      return (await tx.query(`SELECT ${COLUMNS} FROM gst_registrations WHERE id = $1`, [id])).rows[0];
    });
  }
}
