import { GST_STATES, validateGstin } from "@veyra-sales/money";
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
  ownerFilter,
  ownersFor,
  possibleDuplicate,
  setClause,
  setTags,
  tagFilter,
  toPage,
  withTags,
} from "./common.js";

export type GstTreatment = "registered" | "unregistered" | "composition" | "sez" | "overseas" | "consumer";

export interface CompanyInput {
  name: string;
  legal_name?: string | null;
  website?: string | null;
  industry?: string | null;
  company_size?: string | null;
  gst_treatment?: GstTreatment;
  gstin?: string | null;
  pan?: string | null;
  country?: string;
  state_code?: string | null;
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
  state_code?: string | null;
  postal_code?: string | null;
  country?: string;
  is_default?: boolean;
}

export const COMPANY_COLUMNS = `c.id, c.name, c.legal_name, c.website, c.domain, c.industry, c.company_size, c.gst_treatment,
  c.gstin, c.pan, c.country, c.state_code, c.account_type, c.status, c.payment_terms_days, c.credit_limit,
  c.description, c.price_list_id, c.owner_member_id, c.archived_at, c.created_at, c.updated_at`;

/** A price list must exist (same tenant, enforced by the composite FK) and not be archived. */
async function assertPriceList(tx: Tx, priceListId: string | null | undefined) {
  if (!priceListId) return;
  const { rows } = await tx.query("SELECT archived_at FROM price_lists WHERE id = $1", [priceListId]);
  if (!rows[0] || rows[0].archived_at)
    throw validation("Price list not found", [
      { field: "price_list_id", code: "not_found", message: "Choose an active price list" },
    ]);
}

const GSTIN_REQUIRED: GstTreatment[] = ["registered", "composition", "sez"];

/**
 * GST rules for a customer account (docs/finance/calculation-rules-and-gst.md §2):
 * - registered, composition and SEZ customers need a valid GSTIN (format, state code, checksum);
 * - the GSTIN's first two digits are the customer's state, which drives CGST+SGST vs IGST later;
 * - overseas customers are outside India and carry no GSTIN.
 */
export function normalizeGst<T extends Partial<CompanyInput>>(input: T): T {
  const out = { ...input };
  if (out.gstin) {
    const gstin = out.gstin.trim().toUpperCase();
    const result = validateGstin(gstin);
    if (!result.valid)
      throw validation("GSTIN is not valid", [
        {
          field: "gstin",
          code: `gstin_${result.reason}`,
          message: "Check the GSTIN: format, state code and check digit",
        },
      ]);
    out.gstin = gstin;
    if (out.state_code && out.state_code !== result.stateCode)
      throw validation("State does not match the GSTIN", [
        {
          field: "state_code",
          code: "state_mismatch",
          message: `The GSTIN belongs to state ${result.stateCode}`,
        },
      ]);
    out.state_code = result.stateCode;
    if (!out.pan) out.pan = gstin.slice(2, 12);
  }
  if (out.pan) out.pan = out.pan.trim().toUpperCase();
  if (out.state_code && !GST_STATES[out.state_code])
    throw validation("Unknown state code", [
      { field: "state_code", code: "invalid_state", message: "Use a GST state code such as 29" },
    ]);
  if (out.gst_treatment && GSTIN_REQUIRED.includes(out.gst_treatment) && !out.gstin)
    throw validation("A GSTIN is required for this GST treatment", [
      { field: "gstin", code: "required", message: "Enter the customer's GSTIN" },
    ]);
  if (out.gst_treatment === "overseas") {
    if (out.gstin)
      throw validation("Overseas customers do not have a GSTIN", [
        { field: "gstin", code: "not_allowed", message: "Remove the GSTIN" },
      ]);
    if (out.country === "IN")
      throw validation("Overseas customers must be outside India", [
        { field: "country", code: "invalid", message: "Choose the customer's country" },
      ]);
  }
  return out;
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
  const input = normalizeGst({ gst_treatment: "unregistered" as GstTreatment, country: "IN", ...raw });
  const ownerId = input.owner_member_id ?? ctx.memberId;
  await assertAssignableOwner(tx, grants, ctx.memberId, "company:write", ownerId);
  const domain = domainFromWebsite(input.website);

  if (input.gstin) {
    const { rows } = await tx.query(
      "SELECT id, name FROM companies WHERE gstin = $1 AND archived_at IS NULL",
      [input.gstin],
    );
    if (rows[0])
      throw hardDuplicate("gstin", "A company with this GSTIN already exists", {
        type: "company",
        id: rows[0].id,
        label: rows[0].name,
        reason: "Same GSTIN",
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
      `INSERT INTO companies (id, organization_id, name, legal_name, website, domain, industry, company_size, gst_treatment,
         gstin, pan, country, state_code, account_type, status, payment_terms_days, credit_limit, description,
         owner_member_id, created_by, updated_by, price_list_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$20,$21)`,
      [
        id,
        ctx.orgId,
        input.name,
        input.legal_name ?? null,
        input.website ?? null,
        domain,
        input.industry ?? null,
        input.company_size ?? null,
        input.gst_treatment,
        input.gstin ?? null,
        input.pan ?? null,
        input.country,
        input.state_code ?? null,
        input.account_type ?? "prospect",
        input.status ?? "active",
        input.payment_terms_days ?? null,
        input.credit_limit ?? null,
        input.description ?? null,
        ownerId,
        ctx.userId,
        input.price_list_id ?? null,
      ],
    );
  } catch (err) {
    if (isUniqueViolation(err, "companies_gstin_uniq"))
      throw new AppError("conflict", "A company with this GSTIN already exists");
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
    data: { company_id: id, name: input.name, gstin: input.gstin ?? null, owner_member_id: ownerId },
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
          `(c.name ILIKE ${p} OR c.legal_name ILIKE ${p} OR c.gstin ILIKE ${p} OR c.domain ILIKE ${p})`,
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
        "SELECT id, kind, line1, line2, city, state_code, postal_code, country, is_default FROM addresses WHERE company_id = $1 ORDER BY kind, is_default DESC, created_at",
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
      const gstKeys = ["gst_treatment", "gstin", "pan", "state_code", "country"] as const;
      if (gstKeys.some((k) => k in fields)) {
        // Re-validate GST as a whole: the result must be consistent, not just the changed field.
        // A new GSTIN brings its own state code and PAN.
        const gstinChanged = "gstin" in fields && fields.gstin !== before.gstin;
        const merged = normalizeGst({
          gst_treatment: before.gst_treatment,
          gstin: before.gstin,
          pan: gstinChanged && !("pan" in fields) ? null : before.pan,
          country: before.country,
          state_code: gstinChanged && !("state_code" in fields) ? null : before.state_code,
          ...fields,
        });
        for (const k of gstKeys) next[k] = merged[k] ?? null;
        next.gst_treatment = merged.gst_treatment;
        next.country = merged.country;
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
          if (isUniqueViolation(err, "companies_gstin_uniq"))
            throw new AppError("conflict", "A company with this GSTIN already exists");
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
      await this.writableCompany(tx, ctx, companyId);
      validateAddress(input);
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
        `INSERT INTO addresses (id, organization_id, company_id, kind, line1, line2, city, state_code, postal_code, country, is_default)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          id,
          ctx.orgId,
          companyId,
          input.kind,
          input.line1,
          input.line2 ?? null,
          input.city,
          input.state_code ?? null,
          input.postal_code ?? null,
          input.country ?? "IN",
          makeDefault,
        ],
      );
      await writeAudit(tx, ctx, {
        action: "company.address_added",
        entityType: "company",
        entityId: companyId,
        changes: { address_id: id, ...input },
      });
      return (
        await tx.query(
          "SELECT id, kind, line1, line2, city, state_code, postal_code, country, is_default FROM addresses WHERE id = $1",
          [id],
        )
      ).rows[0];
    });
  }

  async updateAddress(ctx: RequestContext, addressId: string, patch: Partial<AddressInput>) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { rows } = await tx.query("SELECT * FROM addresses WHERE id = $1 FOR UPDATE", [addressId]);
      const before = rows[0];
      if (!before) throw notFound("Address");
      await this.writableCompany(tx, ctx, before.company_id);
      const merged = { ...before, ...patch };
      validateAddress(merged);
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
      return (
        await tx.query(
          "SELECT id, kind, line1, line2, city, state_code, postal_code, country, is_default FROM addresses WHERE id = $1",
          [addressId],
        )
      ).rows[0];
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
   * Customer 360: everything the CRM knows about an account. Billing figures are not included
   * until the billing modules exist (Phase 4); the response says so instead of showing zeros.
   */
  async overview(ctx: RequestContext, id: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      const owners = await ownersFor(tx, grants, ctx.memberId, "company:read");
      const company = await loadCompany(tx, id);
      assertReadable(owners, company.owner_member_id, "Company");
      const { rows: addresses } = await tx.query(
        "SELECT id, kind, line1, line2, city, state_code, postal_code, country, is_default FROM addresses WHERE company_id = $1 ORDER BY kind, is_default DESC",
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
        const sum = (status: string) => {
          const p: unknown[] = [id, status];
          return tx.query<{ n: number; total: string }>(
            `SELECT count(*)::int AS n, coalesce(sum(value), 0)::text AS total FROM deals d
              WHERE d.company_id = $1 AND d.status = $2 AND d.archived_at IS NULL
                AND ${ownerFilter(dealOwners, "d.owner_member_id", p)}`,
            p,
          );
        };
        const [open, won] = await Promise.all([sum("open"), sum("won")]);
        deals = {
          items: rows,
          open: { count: open.rows[0]!.n, value: open.rows[0]!.total },
          won: { count: won.rows[0]!.n, value: won.rows[0]!.total },
        };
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
        billing: {
          available: false,
          message:
            "Quotations, invoices, payments and outstanding balance appear here once billing is enabled.",
        },
      };
    });
  }
}

export function validateAddress(a: Partial<AddressInput>) {
  const country = a.country ?? "IN";
  if (country === "IN") {
    if (!a.state_code)
      throw validation("State is required for Indian addresses", [
        { field: "state_code", code: "required", message: "Choose a state" },
      ]);
    if (!GST_STATES[a.state_code])
      throw validation("Unknown state code", [
        { field: "state_code", code: "invalid_state", message: "Use a GST state code such as 29" },
      ]);
    if (a.postal_code && !/^[1-9][0-9]{5}$/.test(a.postal_code))
      throw validation("Enter a 6-digit PIN code", [
        { field: "postal_code", code: "invalid", message: "Enter a 6-digit PIN code" },
      ]);
  }
}
