import {
  TAX_ID_TYPES,
  getCountryPack,
  validateAddress,
  validateTaxId,
  type TaxIdType,
} from "@veyra-sales/country-packs";
import { writeAudit } from "../../../shared/audit.js";
import type { RequestContext } from "../../../shared/context.js";
import { isUniqueViolation, withTenant, type Db } from "../../../shared/db.js";
import { conflict, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { loadGrants } from "./authorization.js";

export interface TaxRegistrationInput {
  /** Defaults to the organization's country. */
  country?: string;
  /** Defaults to the country pack's registration type (GSTIN, TRN, VAT number, sales tax permit). */
  tax_id_type?: TaxIdType;
  tax_id: string;
  /** Region of the registration (Indian state from the GSTIN, US state, emirate). */
  region_code?: string | null;
  legal_name: string;
  trade_name?: string | null;
  address_line1: string;
  address_line2?: string | null;
  city: string;
  postal_code?: string | null;
  is_default?: boolean;
}

const COLUMNS = `id, country, tax_id_type, tax_id, region_code, legal_name, trade_name, address_line1, address_line2, city,
  postal_code, is_default, status, created_at`;

/**
 * The organization's own tax registrations: GSTINs (one per Indian state), a UAE TRN, a UK VAT
 * number, US sales tax permits. Documents are issued under the default active registration.
 */
export class TaxRegistrationService {
  constructor(private readonly db: Db) {}

  async list(ctx: RequestContext) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("org:read");
      const { rows } = await tx.query(
        `SELECT ${COLUMNS} FROM tax_registrations ORDER BY is_default DESC, tax_id`,
      );
      return rows.map((r) => ({
        ...r,
        tax_id_label: TAX_ID_TYPES[r.tax_id_type as TaxIdType]?.label ?? "Tax ID",
      }));
    });
  }

  async create(ctx: RequestContext, input: TaxRegistrationInput) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("org:manage");
      const { rows: org } = await tx.query("SELECT country, tax_regime FROM organizations WHERE id = $1", [
        ctx.orgId,
      ]);
      const country = (input.country ?? org[0].country).toUpperCase();
      const pack = getCountryPack(country);
      const type = input.tax_id_type ?? pack.registrationIdType ?? "OTHER";
      if (org[0].tax_regime === "in_gst" && type !== "IN_GSTIN")
        throw validation("Indian GST registrations need a GSTIN", [
          { field: "tax_id_type", code: "invalid", message: "Use a GSTIN" },
        ]);
      const check = validateTaxId(type, input.tax_id);
      if (!check.valid) {
        const label = TAX_ID_TYPES[type].label;
        throw validation(`Invalid ${label}`, [
          {
            field: "tax_id",
            code: type === "IN_GSTIN" ? `gstin_${check.reason}` : `tax_id_${check.reason}`,
            message: `Check the ${label}: format and check digit`,
          },
        ]);
      }
      const regionCode = check.derived?.regionCode ?? input.region_code ?? null;
      const issues = validateAddress({
        country,
        line1: input.address_line1,
        city: input.city,
        regionCode,
        postalCode: input.postal_code ?? null,
      });
      if (issues.length)
        throw validation(
          issues[0]!.message,
          issues.map((i) => ({
            field:
              i.field === "line1"
                ? "address_line1"
                : i.field === "regionCode"
                  ? "region_code"
                  : i.field === "postalCode"
                    ? "postal_code"
                    : i.field,
            code: "invalid",
            message: i.message,
          })),
        );
      const { rows: existing } = await tx.query("SELECT count(*)::int AS n FROM tax_registrations");
      const makeDefault = input.is_default ?? existing[0].n === 0;
      if (makeDefault) await tx.query("UPDATE tax_registrations SET is_default = false WHERE is_default");
      const id = newId();
      try {
        const { rows } = await tx.query(
          `INSERT INTO tax_registrations (id, organization_id, country, tax_id_type, tax_id, region_code, legal_name, trade_name,
             address_line1, address_line2, city, postal_code, is_default, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING ${COLUMNS}`,
          [
            id,
            ctx.orgId,
            country,
            type,
            check.normalized,
            regionCode,
            input.legal_name,
            input.trade_name ?? null,
            input.address_line1,
            input.address_line2 ?? null,
            input.city,
            input.postal_code?.trim() || null,
            makeDefault,
            ctx.userId,
          ],
        );
        await writeAudit(tx, ctx, {
          action: "tax_registration.created",
          entityType: "tax_registration",
          entityId: id,
          changes: { tax_id_type: type, tax_id: check.normalized },
        });
        return { ...rows[0], tax_id_label: TAX_ID_TYPES[type].label };
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict("This tax ID is already registered for the organization");
        throw err;
      }
    });
  }

  async setDefault(ctx: RequestContext, id: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("org:manage");
      const { rows } = await tx.query(
        "SELECT id FROM tax_registrations WHERE id = $1 AND status = 'active'",
        [id],
      );
      if (!rows[0]) throw notFound("Tax registration");
      await tx.query("UPDATE tax_registrations SET is_default = false WHERE is_default");
      await tx.query("UPDATE tax_registrations SET is_default = true, updated_by = $2 WHERE id = $1", [
        id,
        ctx.userId,
      ]);
      await writeAudit(tx, ctx, {
        action: "tax_registration.default_set",
        entityType: "tax_registration",
        entityId: id,
      });
      return (await tx.query(`SELECT ${COLUMNS} FROM tax_registrations WHERE id = $1`, [id])).rows[0];
    });
  }
}
