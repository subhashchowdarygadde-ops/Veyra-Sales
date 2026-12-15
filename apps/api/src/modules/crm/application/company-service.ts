import {
  TAX_ID_TYPES,
  getCountryPack,
  isCountryCode,
  validateAddress as checkAddress,
  validateTaxId,
  type TaxIdType,
} from "@veyra-sales/country-packs";
import { isSupportedCurrency } from "@veyra-sales/money";
import { diff, writeAudit } from "../../../shared/audit.js";
import type { RequestContext } from "../../../shared/context.js";
import { isUniqueViolation, withTenant, type Db, type Tx } from "../../../shared/db.js";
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
  domainFromWebsite,
  findSimilarCompanies,
  hardDuplicate,
  likePattern,
  normalizeMoney,
  ownerFilter,
  ownersFor,
  possibleDuplicate,
  setClause,
  setTags,
  tagFilter,
  toPage,
  withTags,
} from "./common.js";

export type TaxStatus = "registered" | "unregistered" | "consumer";
/** India GST only: composition dealers and SEZ units. */
export type TaxDetail = "composition" | "sez";

export interface OtherTaxId {
  type: TaxIdType;
  value: string;
}

export interface CompanyInput {
  name: string;
  legal_name?: string | null;
  website?: string | null;
  industry?: string | null;
  company_size?: string | null;
  tax_status?: TaxStatus;
  tax_detail?: TaxDetail | null;
  tax_id_type?: TaxIdType | null;
  tax_id?: string | null;
  other_tax_ids?: OtherTaxId[];
  /** US sales tax: the customer holds a resale or exemption certificate. */
  tax_exempt?: boolean;
  /** Currency new documents for this customer default to. */
  default_currency?: string | null;
  /** ISO 3166-1 alpha-2. Defaults to the organization's country. */
  country?: string;
  region_code?: string | null;
  account_type?: "prospect" | "customer" | "partner" | "other";
  status?: "active" | "inactive";
  payment_terms_days?: number | null;
  credit_limit?: string | null;
  description?: string | null;
  /** Customer-specific pricing (catalogue module). */
  price_list_id?: string | null;
  owner_member_id?: string;
  tags?: string[];
  confirm_duplicate?: boolean;
}

export interface AddressInput {
  kind: "billing" | "shipping" | "other";
  line1: string;
  line2?: string | null;
  city: string;
  /** Region from the country's list (Indian GST state code, US state, emirate) where it has one. */
  region_code?: string | null;
  /** Free-text region for countries without a list. */
  region_name?: string | null;
  postal_code?: string | null;
  /** Defaults to the company's country. */
  country?: string;
  is_default?: boolean;
}

export const COMPANY_COLUMNS = `c.id, c.name, c.legal_name, c.website, c.domain, c.industry, c.company_size, c.tax_status,
  c.tax_detail, c.tax_id_type, c.tax_id, c.other_tax_ids, c.tax_exempt, c.default_currency, c.country, c.region_code,
  c.account_type, c.status, c.payment_terms_days, c.credit_limit,
  c.description, c.price_list_id, c.owner_member_id, c.archived_at, c.created_at, c.updated_at`;

export const ADDRESS_COLUMNS =
  "id, kind, line1, line2, city, region_code, region_name, postal_code, country, is_default";

/** A price list must exist (same tenant, enforced by the composite FK) and not be archived. */
async function assertPriceList(tx: Tx, priceListId: string | null | undefined) {
  if (!priceListId) return;
  const { rows } = await tx.query("SELECT archived_at FROM price_lists WHERE id = $1", [priceListId]);
  if (!rows[0] || rows[0].archived_at)
    throw validation("Price list not found", [
      { field: "price_list_id", code: "not_found", message: "Choose an active price list" },
    ]);
}

function bad(field: string, code: string, message: string) {
  return validation(message, [{ field, code, message }]);
}

/**
 * Tax identity of a customer (docs/finance/calculation-rules-and-gst.md §2b):
 * - the tax ID is validated by its type, taken from the customer's country pack when not given;
 * - a GSTIN carries the customer's Indian state (which drives CGST+SGST vs IGST) and PAN;
 * - registered business customers need a tax ID;
 * - composition and SEZ details exist only for Indian customers of an India GST seller.
 */
export function normalizeTax<T extends Partial<CompanyInput>>(input: T, orgRegime: string): T {
  const out = { ...input };
  const country = (out.country ?? "").toUpperCase();
  if (!isCountryCode(country)) throw bad("country", "invalid", "Choose a country");
  out.country = country;
  const pack = getCountryPack(country);
  if (out.tax_id) {
    const type: TaxIdType = out.tax_id_type ?? pack.customerTaxIdTypes[0] ?? "OTHER";
    const result = validateTaxId(type, out.tax_id);
    const label = TAX_ID_TYPES[type].label;
    if (!result.valid)
      throw bad(
        "tax_id",
        type === "IN_GSTIN" ? `gstin_${result.reason}` : `tax_id_${result.reason}`,
        type === "IN_GSTIN" ? "Check the GSTIN: format, state code and check digit" : `Check the ${label}`,
      );
    out.tax_id_type = type;
    out.tax_id = result.normalized;
    if (type === "IN_GSTIN" && country !== "IN")
      throw bad("country", "invalid", "A GSTIN belongs to an Indian customer");
    const derived = result.derived?.regionCode;
    if (derived) {
      if (out.region_code && out.region_code !== derived)
        throw bad("region_code", "state_mismatch", `The GSTIN belongs to state ${derived}`);
      out.region_code = derived;
    }
    const pan = result.derived?.pan;
    if (pan && !(out.other_tax_ids ?? []).some((t) => t.type === "IN_PAN"))
      out.other_tax_ids = [...(out.other_tax_ids ?? []), { type: "IN_PAN", value: pan }];
  } else {
    out.tax_id = null;
    out.tax_id_type = null;
  }
  out.other_tax_ids = (out.other_tax_ids ?? []).map((t, i) => {
    const r = validateTaxId(t.type, t.value);
    if (!r.valid)
      throw bad(`other_tax_ids.${i}.value`, `tax_id_${r.reason}`, `Check the ${TAX_ID_TYPES[t.type].label}`);
    return { type: t.type, value: r.normalized };
  });
  const regions = pack.address.regions;
  if (out.region_code && regions && !regions.some((r) => r.code === out.region_code))
    throw bad("region_code", "invalid_state", `Choose a valid ${pack.address.regionLabel.toLowerCase()}`);
  if (out.tax_status === "registered" && !out.tax_id)
    throw bad(
      "tax_id",
      "required",
      country === "IN" ? "Enter the customer's GSTIN" : "Enter the customer's tax registration number",
    );
  if (out.tax_detail) {
    if (orgRegime !== "in_gst" || country !== "IN")
      throw bad("tax_detail", "not_allowed", "Composition and SEZ apply to Indian GST customers only");
    if (out.tax_id_type !== "IN_GSTIN" && out.tax_detail === "composition")
      throw bad("tax_id", "required", "Enter the customer's GSTIN");
  }
  if (out.default_currency && !isSupportedCurrency(out.default_currency))
    throw bad(
      "default_currency",
      "unsupported_currency",
      `Currency ${out.default_currency} is not supported`,
    );
  return out;
}

async function orgTaxContext(
  tx: Tx,
): Promise<{ country: string; tax_regime: string; default_currency: string }> {
  const { rows } = await tx.query(
    "SELECT country, tax_regime, default_currency FROM organizations WHERE id = app_current_org()",
  );
  return rows[0];
}

export async function loadCompany(tx: Tx, id: string) {
  const { rows } = await tx.query(`SELECT ${COMPANY_COLUMNS} FROM companies c WHERE c.id = $1`, [id]);
  if (!rows[0]) throw notFound("Company");
  return rows[0];
}

/** Insert a company inside an existing transaction (used by create and by lead conversion). */
export async function insertCompany(
  tx: Tx,
  ctx: RequestContext,
  grants: Grants,
  raw: CompanyInput,
): Promise<string> {
  const org = await orgTaxContext(tx);
  const input = normalizeTax(
    { tax_status: "unregistered" as TaxStatus, ...raw, country: raw.country ?? org.country },
    org.tax_regime,
  );
  const ownerId = input.owner_member_id ?? ctx.memberId;
  await assertAssignableOwner(tx, grants, ctx.memberId, "company:write", ownerId);
  const domain = domainFromWebsite(input.website);

  if (input.tax_id) {
    const { rows } = await tx.query(
      "SELECT id, name FROM companies WHERE tax_id_type = $1 AND tax_id = $2 AND archived_at IS NULL",
      [input.tax_id_type, input.tax_id],
    );
    const label = TAX_ID_TYPES[input.tax_id_type!].label;
    if (rows[0])
      throw hardDuplicate("tax_id", `A company with this ${label} already exists`, {
        type: "company",
        id: rows[0].id,
        label: rows[0].name,
        reason: `Same ${label}`,
      });
  }
  if (!input.confirm_duplicate) {
    const similar = await findSimilarCompanies(tx, input.name, domain);
    if (similar.length) throw possibleDuplicate(similar);
  }

  await assertPriceList(tx, input.price_list_id);
  const id = newId();
  try {
    await tx.query(
      `INSERT INTO companies (id, organization_id, name, legal_name, website, domain, industry, company_size, tax_status,
         tax_id, tax_id_type, country, region_code, account_type, status, payment_terms_days, credit_limit, description,
         owner_member_id, created_by, updated_by, price_list_id, tax_detail, other_tax_ids, tax_exempt, default_currency)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$20,$21,$22,$23,$24,$25)`,
      [
        id,
        ctx.orgId,
        input.name,
        input.legal_name ?? null,
        input.website ?? null,
        domain,
        input.industry ?? null,
        input.company_size ?? null,
        input.tax_status,
        input.tax_id ?? null,
        input.tax_id_type ?? null,
        input.country,
        input.region_code ?? null,
        input.account_type ?? "prospect",
        input.status ?? "active",
        input.payment_terms_days ?? null,
        input.credit_limit
          ? normalizeMoney(input.credit_limit, "credit_limit", input.default_currency ?? org.default_currency)
          : null,
        input.description ?? null,
        ownerId,
        ctx.userId,
        input.price_list_id ?? null,
        input.tax_detail ?? null,
        JSON.stringify(input.other_tax_ids ?? []),
        input.tax_exempt ?? false,
        input.default_currency ?? null,
      ],
    );
  } catch (err) {
    if (isUniqueViolation(err, "companies_tax_id_uniq"))
      throw new AppError("conflict", "A company with this tax ID already exists");
    throw err;
  }
  if (input.tags?.length) await setTags(tx, ctx.orgId, "company", id, input.tags);
  const { tags: _t, confirm_duplicate: _c, ...audited } = input;
  await writeAudit(tx, ctx, {
    action: "company.created",
    entityType: "company",
    entityId: id,
    changes: audited,
  });
  await enqueueEvent(tx, ctx, {
    type: "company.created",
    subjectType: "company",
    subjectId: id,
    data: {
      company_id: id,
      name: input.name,
      country: input.country,
      tax_id: input.tax_id ?? null,
      tax_id_type: input.tax_id_type ?? null,
      owner_member_id: ownerId,
    },
  });
  return id;
}

export interface CompanyListQuery {
  q?: string;
  account_type?: string;
  status?: string;
  owner_member_id?: string;
  tag?: string;
  archived?: boolean;
  limit: number;
  cursor?: string;
}

export class CompanyService {
  constructor(private readonly db: Db) {}

  async list(ctx: RequestContext, query: CompanyListQuery) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      const owners = await ownersFor(tx, grants, ctx.memberId, "company:read");
      const params: unknown[] = [];
      const where = [ownerFilter(owners, "c.owner_member_id", params)];
      where.push(query.archived ? "c.archived_at IS NOT NULL" : "c.archived_at IS NULL");
      if (query.q) {
        params.push(likePattern(query.q));
        const p = `$${params.length}`;
        where.push(
          `(c.name ILIKE ${p} OR c.legal_name ILIKE ${p} OR c.tax_id ILIKE ${p} OR c.domain ILIKE ${p})`,
        );
      }
      for (const col of ["account_type", "status", "owner_member_id"] as const) {
        if (query[col]) {
          params.push(query[col]);
          where.push(`c.${col} = $${params.length}`);
        }
      }
      where.push(tagFilter(query.tag, "company", "c", params));
      where.push(cursorFilter(decodeCursor(query.cursor), "c", params));
      params.push(query.limit + 1);
      const { rows } = await tx.query(
        `SELECT ${COMPANY_COLUMNS},
                (SELECT count(*)::int FROM contacts ct WHERE ct.company_id = c.id AND ct.archived_at IS NULL) AS contact_count,
                (SELECT count(*)::int FROM deals d WHERE d.company_id = c.id AND d.status = 'open' AND d.archived_at IS NULL) AS open_deal_count
           FROM companies c WHERE ${where.join(" AND ")}
          ORDER BY c.created_at DESC, c.id DESC LIMIT $${params.length}`,
        params,
      );
      const page = toPage(rows, query.limit);
      return { ...page, items: await withTags(tx, "company", page.items) };
    });
  }

  async get(ctx: RequestContext, id: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      const owners = await ownersFor(tx, grants, ctx.memberId, "company:read");
      const company = await loadCompany(tx, id);
      assertReadable(owners, company.owner_member_id, "Company");
      const { rows: addresses } = await tx.query(
        `SELECT ${ADDRESS_COLUMNS} FROM addresses WHERE company_id = $1 ORDER BY kind, is_default DESC, created_at`,
        [id],
      );
      return { ...(await withTags(tx, "company", [company]))[0], addresses };
    });
  }

  async create(ctx: RequestContext, input: CompanyInput) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      grants.require("company:write");
      const id = await insertCompany(tx, ctx, grants, input);
      return { ...(await withTags(tx, "company", [await loadCompany(tx, id)]))[0], addresses: [] };
    });
  }

  async update(ctx: RequestContext, id: string, patch: Partial<CompanyInput>) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      const readOwners = await ownersFor(tx, grants, ctx.memberId, "company:read");
      const { rows } = await tx.query(
        `SELECT ${COMPANY_COLUMNS} FROM companies c WHERE c.id = $1 FOR UPDATE`,
        [id],
      );
      const before = rows[0];
      if (!before) throw notFound("Company");
      assertReadable(readOwners, before.owner_member_id, "Company");
      await assertWritable(tx, grants, ctx.memberId, "company:write", before.owner_member_id);

      const { tags, confirm_duplicate: _c, ...fields } = patch;
      const next: Record<string, unknown> = { ...fields };
      const taxKeys = [
        "tax_status",
        "tax_detail",
        "tax_id_type",
        "tax_id",
        "other_tax_ids",
        "country",
        "region_code",
        "default_currency",
      ] as const;
      if (taxKeys.some((k) => k in fields)) {
        // Re-validate the tax identity as a whole: the result must be consistent, not just the
        // changed field. A new GSTIN brings its own state code; a new country clears the region.
        const idChanged = "tax_id" in fields && fields.tax_id !== before.tax_id;
        const countryChanged = "country" in fields && fields.country !== before.country;
        const org = await orgTaxContext(tx);
        const merged = normalizeTax(
          {
            tax_status: before.tax_status,
            tax_detail: before.tax_detail,
            tax_id_type: idChanged && !("tax_id_type" in fields) ? null : before.tax_id_type,
            tax_id: before.tax_id,
            other_tax_ids:
              idChanged && !("other_tax_ids" in fields)
                ? (before.other_tax_ids as OtherTaxId[]).filter((t) => t.type !== "IN_PAN")
                : before.other_tax_ids,
            country: before.country,
            region_code:
              (idChanged || countryChanged) && !("region_code" in fields) ? null : before.region_code,
            default_currency: before.default_currency,
            ...fields,
          },
          org.tax_regime,
        );
        for (const k of taxKeys) next[k] = merged[k] ?? null;
        next.other_tax_ids = JSON.stringify(merged.other_tax_ids ?? []);
      }
      if (fields.credit_limit) {
        const org = await orgTaxContext(tx);
        const currency =
          (next.default_currency as string | null | undefined) ??
          before.default_currency ??
          org.default_currency;
        next.credit_limit = normalizeMoney(fields.credit_limit, "credit_limit", currency);
      }
      if ("website" in fields) next.domain = domainFromWebsite(fields.website);
      if (fields.price_list_id) await assertPriceList(tx, fields.price_list_id);
      if (fields.owner_member_id && fields.owner_member_id !== before.owner_member_id)
        await assertAssignableOwner(tx, grants, ctx.memberId, "company:write", fields.owner_member_id);

      const changes = diff(before, next);
      if (Object.keys(changes).length) {
        const set = setClause(changes, ctx.userId);
        try {
          await tx.query(`UPDATE companies SET ${set.sql} WHERE id = $1`, [id, ...set.values]);
        } catch (err) {
          if (isUniqueViolation(err, "companies_tax_id_uniq"))
            throw new AppError("conflict", "A company with this tax ID already exists");
          throw err;
        }
        await writeAudit(tx, ctx, {
          action: "company.updated",
          entityType: "company",
          entityId: id,
          changes,
        });
      }
      if (tags) await setTags(tx, ctx.orgId, "company", id, tags);
      return (await withTags(tx, "company", [await loadCompany(tx, id)]))[0];
    });
  }

  async setArchived(ctx: RequestContext, id: string, archived: boolean) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      const owners = await ownersFor(tx, grants, ctx.memberId, "company:read");
      const company = await loadCompany(tx, id);
      assertReadable(owners, company.owner_member_id, "Company");
      await assertWritable(tx, grants, ctx.memberId, "company:write", company.owner_member_id);
      if (archived) {
        const { rows } = await tx.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM deals WHERE company_id = $1 AND status = 'open' AND archived_at IS NULL",
          [id],
        );
        if (rows[0]!.n)
          throw new AppError(
            "invalid_state_transition",
            "Close or move this company's open deals before archiving it",
          );
      }
      await tx.query(
        `UPDATE companies SET archived_at = ${archived ? "now()" : "NULL"}, updated_by = $2 WHERE id = $1`,
        [id, ctx.userId],
      );
      await writeAudit(tx, ctx, {
        action: archived ? "company.archived" : "company.restored",
        entityType: "company",
        entityId: id,
      });
      return loadCompany(tx, id);
    });
  }

  // ---------------------------------------------------------------- addresses
  private async writableCompany(tx: Tx, ctx: RequestContext, companyId: string) {
    const grants = await loadGrants(tx, ctx.memberId);
    const owners = await ownersFor(tx, grants, ctx.memberId, "company:read");
    const company = await loadCompany(tx, companyId);
    assertReadable(owners, company.owner_member_id, "Company");
    await assertWritable(tx, grants, ctx.memberId, "company:write", company.owner_member_id);
    return company;
  }

  async addAddress(ctx: RequestContext, companyId: string, input: AddressInput) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const company = await this.writableCompany(tx, ctx, companyId);
      const address = validateAddress({ ...input, country: input.country ?? company.country });
      const { rows: existing } = await tx.query(
        "SELECT 1 FROM addresses WHERE company_id = $1 AND kind = $2",
        [companyId, input.kind],
      );
      const makeDefault = input.is_default ?? existing.length === 0;
      if (makeDefault)
        await tx.query("UPDATE addresses SET is_default = false WHERE company_id = $1 AND kind = $2", [
          companyId,
          input.kind,
        ]);
      const id = newId();
      await tx.query(
        `INSERT INTO addresses (id, organization_id, company_id, kind, line1, line2, city, region_code, region_name,
           postal_code, country, is_default)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          id,
          ctx.orgId,
          companyId,
          address.kind,
          address.line1,
          address.line2 ?? null,
          address.city,
          address.region_code ?? null,
          address.region_name ?? null,
          address.postal_code ?? null,
          address.country,
          makeDefault,
        ],
      );
      await writeAudit(tx, ctx, {
        action: "company.address_added",
        entityType: "company",
        entityId: companyId,
        changes: { address_id: id, ...input },
      });
      return (await tx.query(`SELECT ${ADDRESS_COLUMNS} FROM addresses WHERE id = $1`, [id])).rows[0];
    });
  }

  async updateAddress(ctx: RequestContext, addressId: string, patch: Partial<AddressInput>) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { rows } = await tx.query("SELECT * FROM addresses WHERE id = $1 FOR UPDATE", [addressId]);
      const before = rows[0];
      if (!before) throw notFound("Address");
      await this.writableCompany(tx, ctx, before.company_id);
      const merged = validateAddress({ ...before, ...patch });
      if ("postal_code" in patch) patch = { ...patch, postal_code: merged.postal_code ?? null };
      if (patch.is_default)
        await tx.query(
          "UPDATE addresses SET is_default = false WHERE company_id = $1 AND kind = $2 AND id <> $3",
          [before.company_id, merged.kind, addressId],
        );
      const changes = diff(before, patch);
      if (Object.keys(changes).length) {
        const cols = Object.keys(changes);
        await tx.query(
          `UPDATE addresses SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(", ")} WHERE id = $1`,
          [addressId, ...cols.map((c) => changes[c]!.to)],
        );
        await writeAudit(tx, ctx, {
          action: "company.address_updated",
          entityType: "company",
          entityId: before.company_id,
          changes: { address_id: addressId, ...changes },
        });
      }
      return (await tx.query(`SELECT ${ADDRESS_COLUMNS} FROM addresses WHERE id = $1`, [addressId])).rows[0];
    });
  }

  async deleteAddress(ctx: RequestContext, addressId: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { rows } = await tx.query("SELECT * FROM addresses WHERE id = $1 FOR UPDATE", [addressId]);
      if (!rows[0]) throw notFound("Address");
      await this.writableCompany(tx, ctx, rows[0].company_id);
      await tx.query("DELETE FROM addresses WHERE id = $1", [addressId]);
      await writeAudit(tx, ctx, {
        action: "company.address_deleted",
        entityType: "company",
        entityId: rows[0].company_id,
        changes: { address_id: addressId },
      });
    });
  }

  /**
   * Customer 360: everything the CRM knows about an account. Billing figures come from the billing
   * module's own endpoint (GET /companies/:id/billing-summary), so CRM does not depend on billing.
   */
  async overview(ctx: RequestContext, id: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      const owners = await ownersFor(tx, grants, ctx.memberId, "company:read");
      const company = await loadCompany(tx, id);
      assertReadable(owners, company.owner_member_id, "Company");
      const { rows: addresses } = await tx.query(
        `SELECT ${ADDRESS_COLUMNS} FROM addresses WHERE company_id = $1 ORDER BY kind, is_default DESC`,
        [id],
      );

      const contactScope = grants.scope("contact:read");
      const contacts = contactScope
        ? (
            await tx.query(
              `SELECT id, first_name, last_name, email, phone, job_title, is_primary, owner_member_id
                 FROM contacts WHERE company_id = $1 AND archived_at IS NULL ORDER BY is_primary DESC, first_name`,
              [id],
            )
          ).rows
        : null;

      let deals = null;
      if (grants.scope("deal:read")) {
        const dealOwners = await ownersFor(tx, grants, ctx.memberId, "deal:read");
        const params: unknown[] = [id];
        const { rows } = await tx.query(
          `SELECT d.id, d.number, d.name, d.status, d.value, d.currency, d.expected_close_date, d.owner_member_id,
                  s.name AS stage_name, s.probability, d.won_at, d.lost_at
             FROM deals d JOIN pipeline_stages s ON s.id = d.stage_id
            WHERE d.company_id = $1 AND d.archived_at IS NULL AND ${ownerFilter(dealOwners, "d.owner_member_id", params)}
            ORDER BY d.created_at DESC LIMIT 50`,
          params,
        );
        // Totals per currency: amounts in different currencies are never added together.
        const sum = async (status: string) => {
          const p: unknown[] = [id, status];
          const { rows: byCurrency } = await tx.query<{ currency: string; n: number; total: string }>(
            `SELECT d.currency, count(*)::int AS n, sum(value)::text AS total FROM deals d
              WHERE d.company_id = $1 AND d.status = $2 AND d.archived_at IS NULL
                AND ${ownerFilter(dealOwners, "d.owner_member_id", p)}
              GROUP BY d.currency ORDER BY d.currency`,
            p,
          );
          return {
            count: byCurrency.reduce((n, r) => n + r.n, 0),
            totals: byCurrency.map((r) => ({ currency: r.currency, value: r.total })),
          };
        };
        const [open, won] = await Promise.all([sum("open"), sum("won")]);
        deals = { items: rows, open, won };
      }

      let activities = null;
      if (grants.scope("activity:read")) {
        const actOwners = await ownersFor(tx, grants, ctx.memberId, "activity:read");
        const params: unknown[] = [id];
        const { rows } = await tx.query(
          `SELECT a.id, a.type, a.title, a.status, a.due_at, a.completed_at, a.priority, a.assigned_member_id,
                  a.lead_id, a.contact_id, a.company_id, a.deal_id, a.created_at
             FROM activities a
            WHERE (a.company_id = $1
                   OR a.contact_id IN (SELECT id FROM contacts WHERE company_id = $1)
                   OR a.deal_id IN (SELECT id FROM deals WHERE company_id = $1))
              AND ${ownerFilter(actOwners, "a.assigned_member_id", params)}
            ORDER BY coalesce(a.completed_at, a.due_at, a.created_at) DESC LIMIT 50`,
          params,
        );
        activities = rows;
      }

      return {
        company: (await withTags(tx, "company", [company]))[0],
        addresses,
        contacts,
        deals,
        activities,
      };
    });
  }
}

/** Validate an address against its country's format; returns it with country and postal code normalized. */
export function validateAddress<T extends Partial<AddressInput>>(a: T): T & { country: string } {
  const country = (a.country ?? "").toUpperCase();
  const issues = checkAddress(
    {
      country,
      line1: a.line1 ?? "",
      city: a.city ?? "",
      regionCode: a.region_code ?? null,
      regionName: a.region_name ?? null,
      postalCode: a.postal_code ?? null,
    },
    { postalOptional: true },
  );
  if (issues.length) {
    const field =
      { regionCode: "region_code", postalCode: "postal_code" }[issues[0]!.field as string] ??
      issues[0]!.field;
    throw validation(issues[0]!.message, [
      {
        field,
        code: issues[0]!.field === "regionCode" ? "invalid_state" : "invalid",
        message: issues[0]!.message,
      },
    ]);
  }
  const postal = a.postal_code?.trim();
  return { ...a, country, postal_code: postal ? postal.toUpperCase() : (a.postal_code ?? null) };
}
