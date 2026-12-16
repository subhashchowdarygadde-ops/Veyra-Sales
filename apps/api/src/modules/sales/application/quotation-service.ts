import { Decimal } from "@veyra-sales/money";
import type { Clock } from "../../../shared/clock.js";
import { writeAudit } from "../../../shared/audit.js";
import type { RequestContext } from "../../../shared/context.js";
import { withTenant, withoutTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, notFound, validation } from "../../../shared/errors.js";
import { hashToken, newId, newToken } from "../../../shared/ids.js";
import { enqueueEvent } from "../../../shared/outbox.js";
import { orgToday } from "../../catalogue/index.js";
import {
  assertAssignableOwner,
  assertReadable,
  assertWritable,
  cursorFilter,
  decodeCursor,
  likePattern,
  loadDeal,
  ownerFilter,
  ownersFor,
  toPage,
} from "../../crm/index.js";
import { loadGrants } from "../../organization/index.js";
import {
  buildDocument,
  insertItems,
  itemsToDrafts,
  loadItems,
  totalsColumns,
  type BuiltDocument,
  type Discount,
  type LineDraft,
  type TaxHeaderInput,
  mergeTaxHeader,
  TAX_HEADER_INSERT,
  taxHeaderColumns,
  taxHeaderValues,
} from "./document-builder.js";
import { addDays, docEvents, loadSettings, nextDocumentNumber, recordDocEvent } from "./sales-common.js";

/**
 * Quotations (spec module G). A quotation is a container with immutable versions:
 *   draft ──send──▶ sent ──accept──▶ accepted ──▶ sales order (and, from Phase 4, invoice)
 *                    │  └─reject──▶ rejected
 *                    └─revise──▶ draft (new version; every earlier version is kept unchanged)
 *   draft|sent ──cancel──▶ cancelled
 * "Expired" is derived, never stored: a sent quotation whose valid_until is before today (in the
 * organization's timezone). Expired quotations cannot be accepted; they can be revised.
 */
export interface QuotationInput extends TaxHeaderInput {
  company_id?: string;
  contact_id?: string | null;
  deal_id?: string | null;
  owner_member_id?: string;
  issue_date?: string;
  valid_until?: string;
  prices_include_tax?: boolean;
  document_discount?: Discount | null;
  terms?: string | null;
  notes?: string | null;
  items?: LineDraft[];
}

export interface SendInput {
  email?: { to: string[]; cc?: string[]; subject?: string; message?: string | null } | null;
}

export interface QuotationListQuery {
  q?: string;
  status?: "draft" | "sent" | "accepted" | "rejected" | "cancelled" | "expired";
  company_id?: string;
  deal_id?: string;
  owner_member_id?: string;
  limit: number;
  cursor?: string;
}

const SHARE_GRACE_DAYS = 30;

/** $1 must be today's date in the org timezone. */
const QUOTE_COLUMNS = `q.id, q.number, q.company_id, co.name AS company_name, q.contact_id, q.deal_id, d.name AS deal_name,
  q.owner_member_id, q.status,
  CASE WHEN q.status = 'sent' AND v.valid_until < $1::date THEN 'expired' ELSE q.status END AS effective_status,
  q.current_version_id, v.version, v.issue_date, v.valid_until, v.currency, v.grand_total::text AS grand_total,
  v.locked_at, q.sent_at, q.decided_at, q.decided_by_name, q.decision_channel, q.rejection_reason,
  (q.share_token_hash IS NOT NULL) AS has_share_link, q.share_expires_at, q.created_at, q.updated_at,
  (SELECT so.id FROM sales_orders so WHERE so.quotation_id = q.id AND so.status <> 'cancelled' LIMIT 1) AS sales_order_id,
  (SELECT u.name FROM organization_members m JOIN users u ON u.id = m.user_id WHERE m.id = q.owner_member_id) AS owner_name`;
const QUOTE_FROM = `quotations q JOIN quotation_versions v ON v.id = q.current_version_id
  JOIN companies co ON co.id = q.company_id LEFT JOIN deals d ON d.id = q.deal_id`;

const VERSION_COLUMNS = `v.id, v.version, v.issue_date, v.valid_until, v.prices_include_tax, ${taxHeaderColumns("v")},
  v.supplier, v.customer, v.document_discount_type, v.document_discount_value::text,
  v.round_off_enabled, v.subtotal::text, v.discount_total::text, v.taxable_total::text, v.tax_totals, v.tax_total::text,
  v.round_off::text, v.grand_total::text, v.terms, v.notes, v.locked_at, v.created_at, v.created_by`;

export async function loadQuotation(tx: Tx, id: string, today: string, lock = false) {
  if (lock) await tx.query("SELECT 1 FROM quotations WHERE id = $1 FOR UPDATE", [id]);
  const { rows } = await tx.query(`SELECT ${QUOTE_COLUMNS} FROM ${QUOTE_FROM} WHERE q.id = $2`, [today, id]);
  if (!rows[0]) throw notFound("Quotation");
  return rows[0];
}

export async function loadVersion(tx: Tx, quotationId: string, version?: number) {
  const { rows } = await tx.query(
    `SELECT ${VERSION_COLUMNS} FROM quotation_versions v
      WHERE v.quotation_id = $1 AND ${version ? "v.version = $2" : "v.id = (SELECT current_version_id FROM quotations WHERE id = $1)"}`,
    version ? [quotationId, version] : [quotationId],
  );
  if (!rows[0]) throw notFound("Quotation version");
  return { ...rows[0], items: await loadItems(tx, { quotation_version_id: rows[0].id }) };
}

/** The customer link works until the end of the 30th day after valid_until, in the org timezone. */
async function shareExpiry(tx: Tx, validUntil: string): Promise<Date> {
  const { rows } = await tx.query<{ at: Date }>(
    `SELECT (($1::date + $2::int + 1)::timestamp AT TIME ZONE o.timezone) - interval '1 second' AS at
       FROM organizations o WHERE o.id = app_current_org()`,
    [validUntil, SHARE_GRACE_DAYS],
  );
  return rows[0]!.at;
}

function invalidTransition(message: string) {
  return new AppError("invalid_state_transition", message);
}

/** Business-rule failures that the customer page can show. */
function assertAcceptable(q: { status: string; effective_status: string }) {
  if (q.effective_status === "expired")
    throw invalidTransition("This quotation has expired. Ask for a revised quotation.");
  if (q.status !== "sent") throw invalidTransition(`A ${q.status} quotation cannot be accepted or rejected`);
}

export class QuotationService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly webPublicUrl: string,
  ) {}

  private shareUrl(token: string) {
    return `${this.webPublicUrl.replace(/\/$/, "")}/q/${token}`;
  }

  // ------------------------------------------------------------------ reading
  async list(ctx: RequestContext, query: QuotationListQuery) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      const owners = await ownersFor(tx, grants, ctx.memberId, "quotation:read");
      const today = await orgToday(tx, this.clock.now());
      const params: unknown[] = [today];
      const where = [ownerFilter(owners, "q.owner_member_id", params)];
      if (query.q) {
        params.push(likePattern(query.q));
        where.push(`(q.number ILIKE $${params.length} OR co.name ILIKE $${params.length})`);
      }
      if (query.status === "expired") where.push("q.status = 'sent' AND v.valid_until < $1::date");
      else if (query.status === "sent") where.push("q.status = 'sent' AND v.valid_until >= $1::date");
      else if (query.status) {
        params.push(query.status);
        where.push(`q.status = $${params.length}`);
      }
      for (const col of ["company_id", "deal_id", "owner_member_id"] as const) {
        if (query[col]) {
          params.push(query[col]);
          where.push(`q.${col} = $${params.length}`);
        }
      }
      where.push(cursorFilter(decodeCursor(query.cursor), "q", params));
      params.push(query.limit + 1);
      const { rows } = await tx.query(
        `SELECT ${QUOTE_COLUMNS} FROM ${QUOTE_FROM} WHERE ${where.join(" AND ")}
          ORDER BY q.created_at DESC, q.id DESC LIMIT $${params.length}`,
        params,
      );
      return toPage(rows, query.limit);
    });
  }

  private async readable(tx: Tx, ctx: RequestContext, id: string, lock = false) {
    const grants = await loadGrants(tx, ctx.memberId);
    const owners = await ownersFor(tx, grants, ctx.memberId, "quotation:read");
    const today = await orgToday(tx, this.clock.now());
    const q = await loadQuotation(tx, id, today, lock);
    assertReadable(owners, q.owner_member_id, "Quotation");
    return { grants, q, today };
  }

  async get(ctx: RequestContext, id: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { q } = await this.readable(tx, ctx, id);
      const current = await loadVersion(tx, id);
      const { rows: versions } = await tx.query(
        `SELECT version, issue_date, valid_until, grand_total::text, locked_at, created_at
           FROM quotation_versions WHERE quotation_id = $1 ORDER BY version DESC`,
        [id],
      );
      return { ...q, current, versions };
    });
  }

  async version(ctx: RequestContext, id: string, version: number) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { q } = await this.readable(tx, ctx, id);
      return {
        quotation: { id: q.id, number: q.number, status: q.status },
        ...(await loadVersion(tx, id, version)),
      };
    });
  }

  async history(ctx: RequestContext, id: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      await this.readable(tx, ctx, id);
      return docEvents(tx, id);
    });
  }

  /** Data for the PDF renderer: the version's snapshot, never live records. */
  async documentData(ctx: RequestContext, id: string, version?: number) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { q } = await this.readable(tx, ctx, id);
      return { quotation: q, version: await loadVersion(tx, id, version) };
    });
  }

  // ------------------------------------------------------------------ writing
  private async writeVersion(
    tx: Tx,
    ctx: RequestContext,
    quotationId: string,
    versionNo: number,
    input: QuotationInput & { issue_date: string; valid_until: string; round_off: boolean },
    built: BuiltDocument,
  ) {
    const versionId = newId();
    const t = totalsColumns(built);
    await tx.query(
      `INSERT INTO quotation_versions (id, organization_id, quotation_id, version, issue_date, valid_until,
         prices_include_tax, supplier, customer, document_discount_type, document_discount_value,
         round_off_enabled, subtotal, discount_total, taxable_total, tax_totals, tax_total, round_off, grand_total, terms, notes,
         created_by, ${TAX_HEADER_INSERT})
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29)`,
      [
        versionId,
        ctx.orgId,
        quotationId,
        versionNo,
        input.issue_date,
        input.valid_until,
        input.prices_include_tax ?? false,
        t.supplier,
        t.customer,
        input.document_discount?.type ?? null,
        input.document_discount?.value ?? null,
        input.round_off,
        t.subtotal,
        t.discount_total,
        t.taxable_total,
        t.tax_totals,
        t.tax_total,
        t.round_off,
        t.grand_total,
        input.terms ?? null,
        input.notes ?? null,
        ctx.userId,
        ...taxHeaderValues(built),
      ],
    );
    await insertItems(tx, ctx.orgId, { quotation_version_id: versionId }, built.lines, built.totals.lines);
    return versionId;
  }

  private async resolveDates(tx: Tx, ctx: RequestContext, input: QuotationInput) {
    const settings = await loadSettings(tx, ctx.orgId);
    const issueDate = input.issue_date ?? (await orgToday(tx, this.clock.now()));
    const validUntil = input.valid_until ?? addDays(issueDate, settings.quotation_validity_days);
    if (validUntil < issueDate)
      throw validation("Valid until must be on or after the issue date", [
        {
          field: "valid_until",
          code: "before_issue_date",
          message: "Choose a date on or after the issue date",
        },
      ]);
    return { settings, issueDate, validUntil };
  }

  private async build(
    tx: Tx,
    input: QuotationInput & { company_id: string },
    issueDate: string,
    roundOff: boolean,
    items: LineDraft[],
  ) {
    return buildDocument(
      tx,
      {
        company_id: input.company_id,
        contact_id: input.contact_id,
        issue_date: issueDate,
        prices_include_tax: input.prices_include_tax ?? false,
        ...mergeTaxHeader({}, input, false),
        document_discount: input.document_discount,
        round_off: roundOff,
      },
      items,
    );
  }

  /**
   * Calculate a quotation without saving it (live totals in the builder). Runs the same builder,
   * tax resolution and money engine as create, so the preview and the saved document agree.
   */
  async preview(ctx: RequestContext, input: QuotationInput & { company_id: string; items: LineDraft[] }) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      grants.require("quotation:write");
      const { settings, issueDate, validUntil } = await this.resolveDates(tx, ctx, input);
      const built = await this.build(tx, input, issueDate, settings.round_off_to_whole, input.items);
      return {
        issue_date: issueDate,
        valid_until: validUntil,
        currency: built.currency,
        exchange_rate: built.exchange_rate,
        tax_regime: built.tax_regime,
        tax_treatment: built.tax_treatment,
        place_of_supply_region: built.place_of_supply_region,
        place_of_supply_country: built.place_of_supply_country,
        sales_tax_rate_id: built.sales_tax_rate_id,
        tax_notes: built.tax_notes,
        supplier_registered: built.supplier.registered,
        lines: built.lines.map((l, i) => ({ ...l, ...built.totals.lines[i]! })),
        totals: built.totals,
      };
    });
  }

  async create(ctx: RequestContext, raw: QuotationInput) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      grants.require("quotation:write");
      const input = { ...raw };
      let items = input.items;
      if (input.deal_id) {
        const dealOwners = await ownersFor(tx, grants, ctx.memberId, "deal:read");
        const deal = await loadDeal(tx, input.deal_id).catch(() => {
          throw validation("Deal not found", [
            { field: "deal_id", code: "not_found", message: "Choose a deal" },
          ]);
        });
        if (!(dealOwners === null || dealOwners.includes(deal.owner_member_id)))
          throw validation("Deal not found", [
            { field: "deal_id", code: "not_found", message: "Choose a deal" },
          ]);
        if (input.company_id && input.company_id !== deal.company_id)
          throw validation("The deal belongs to another customer", [
            { field: "deal_id", code: "company_mismatch", message: "Choose a deal of this customer" },
          ]);
        input.company_id = deal.company_id;
        if (input.contact_id === undefined) input.contact_id = deal.primary_contact_id;
        if (!items) {
          const { rows } = await tx.query(
            `SELECT product_id, name, description, quantity::text, unit_price::text, discount_percent::text
               FROM deal_items WHERE deal_id = $1 ORDER BY position`,
            [deal.id],
          );
          items = rows.map((r) => ({
            product_id: r.product_id,
            name: r.name,
            description: r.description,
            quantity: r.quantity,
            unit_price: r.unit_price,
            discount: new Decimal(r.discount_percent).isZero()
              ? null
              : { type: "percent" as const, value: r.discount_percent },
          }));
        }
      }
      if (!input.company_id)
        throw validation("Choose a customer", [
          { field: "company_id", code: "required", message: "Choose a customer" },
        ]);
      const companyOwners = await ownersFor(tx, grants, ctx.memberId, "company:read");
      const { rows: co } = await tx.query("SELECT owner_member_id FROM companies WHERE id = $1", [
        input.company_id,
      ]);
      if (!co[0] || !(companyOwners === null || companyOwners.includes(co[0].owner_member_id)))
        throw validation("Customer not found", [
          { field: "company_id", code: "not_found", message: "Choose a customer" },
        ]);
      const ownerId = input.owner_member_id ?? ctx.memberId;
      await assertAssignableOwner(tx, grants, ctx.memberId, "quotation:write", ownerId);

      const { settings, issueDate, validUntil } = await this.resolveDates(tx, ctx, input);
      const built = await this.build(
        tx,
        input as QuotationInput & { company_id: string },
        issueDate,
        settings.round_off_to_whole,
        items ?? [],
      );
      const id = newId();
      const number = await nextDocumentNumber(
        tx,
        ctx.orgId,
        "quotation",
        settings.quotation_prefix,
        issueDate,
        settings.fy_start_month,
        { pattern: settings.number_pattern, maxLength: settings.number_max_length },
      );
      const now = this.clock.now();
      await tx.query(
        `INSERT INTO quotations (id, organization_id, number, company_id, contact_id, deal_id, owner_member_id, status, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'draft',$8,$8)`,
        [
          id,
          ctx.orgId,
          number,
          input.company_id,
          input.contact_id ?? null,
          input.deal_id ?? null,
          ownerId,
          ctx.userId,
        ],
      );
      const versionId = await this.writeVersion(
        tx,
        ctx,
        id,
        1,
        {
          ...input,
          issue_date: issueDate,
          valid_until: validUntil,
          terms: input.terms !== undefined ? input.terms : settings.default_terms,
          round_off: settings.round_off_to_whole,
        },
        built,
      );
      await tx.query("UPDATE quotations SET current_version_id = $2 WHERE id = $1", [id, versionId]);
      await recordDocEvent(tx, ctx.orgId, {
        documentType: "quotation",
        documentId: id,
        version: 1,
        event: "created",
        actorType: "user",
        actorId: ctx.userId,
        at: now,
      });
      await writeAudit(tx, ctx, {
        action: "quotation.created",
        entityType: "quotation",
        entityId: id,
        changes: {
          number,
          company_id: input.company_id,
          deal_id: input.deal_id ?? null,
          grand_total: built.totals.grandTotal,
          lines: built.lines.length,
        },
      });
      await enqueueEvent(tx, ctx, {
        type: "quotation.created",
        subjectType: "quotation",
        subjectId: id,
        data: {
          quotation_id: id,
          number,
          company_id: input.company_id,
          deal_id: input.deal_id ?? null,
          grand_total: built.totals.grandTotal,
          currency: built.currency,
        },
      });
      return this.getIn(tx, id);
    });
  }

  private async getIn(tx: Tx, id: string) {
    const today = await orgToday(tx, this.clock.now());
    return { ...(await loadQuotation(tx, id, today)), current: await loadVersion(tx, id) };
  }

  private async writable(
    tx: Tx,
    ctx: RequestContext,
    id: string,
    permission: "quotation:write" | "quotation:send",
  ) {
    const r = await this.readable(tx, ctx, id, true);
    await assertWritable(tx, r.grants, ctx.memberId, permission, r.q.owner_member_id);
    return r;
  }

  /** Edit the draft: the current version is replaced in place (it has never been sent). */
  async update(ctx: RequestContext, id: string, patch: QuotationInput) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { q, grants } = await this.writable(tx, ctx, id, "quotation:write");
      if (q.status !== "draft" || q.locked_at)
        throw invalidTransition("Only a draft can be edited. Revise the quotation to change it.");
      const current = await loadVersion(tx, id);
      if (patch.owner_member_id && patch.owner_member_id !== q.owner_member_id)
        await assertAssignableOwner(tx, grants, ctx.memberId, "quotation:write", patch.owner_member_id);
      if (patch.company_id && patch.company_id !== q.company_id && q.deal_id)
        throw validation("The quotation is linked to a deal of another customer", [
          { field: "company_id", code: "company_mismatch", message: "Customer is fixed by the deal" },
        ]);
      const merged: QuotationInput & { company_id: string } = {
        company_id: patch.company_id ?? q.company_id,
        contact_id: patch.contact_id !== undefined ? patch.contact_id : q.contact_id,
        issue_date: patch.issue_date ?? current.issue_date,
        valid_until: patch.valid_until ?? current.valid_until,
        prices_include_tax: patch.prices_include_tax ?? current.prices_include_tax,
        ...mergeTaxHeader(current, patch, Boolean(patch.company_id && patch.company_id !== q.company_id)),
        document_discount:
          patch.document_discount !== undefined
            ? patch.document_discount
            : current.document_discount_type
              ? { type: current.document_discount_type, value: current.document_discount_value }
              : null,
        terms: patch.terms !== undefined ? patch.terms : current.terms,
        notes: patch.notes !== undefined ? patch.notes : current.notes,
      };
      if (merged.valid_until! < merged.issue_date!)
        throw validation("Valid until must be on or after the issue date", [
          {
            field: "valid_until",
            code: "before_issue_date",
            message: "Choose a date on or after the issue date",
          },
        ]);
      const items = patch.items ?? itemsToDrafts(current.items);
      const built = await this.build(tx, merged, merged.issue_date!, current.round_off_enabled, items);
      await tx.query("DELETE FROM document_items WHERE quotation_version_id = $1", [current.id]);
      const t = totalsColumns(built);
      await tx.query(
        `UPDATE quotation_versions SET issue_date = $2, valid_until = $3, prices_include_tax = $4, currency = $5,
           tax_regime = $6, supplier = $7, customer = $8, document_discount_type = $9, document_discount_value = $10,
           subtotal = $11, discount_total = $12, taxable_total = $13, tax_totals = $14, tax_total = $15, round_off = $16,
           grand_total = $17, terms = $18, notes = $19, exchange_rate = $20, tax_treatment = $21,
           place_of_supply_region = $22, place_of_supply_country = $23, sales_tax_rate_id = $24
         WHERE id = $1`,
        [
          current.id,
          merged.issue_date,
          merged.valid_until,
          merged.prices_include_tax,
          t.currency,
          t.tax_regime,
          t.supplier,
          t.customer,
          merged.document_discount?.type ?? null,
          merged.document_discount?.value ?? null,
          t.subtotal,
          t.discount_total,
          t.taxable_total,
          t.tax_totals,
          t.tax_total,
          t.round_off,
          t.grand_total,
          merged.terms ?? null,
          merged.notes ?? null,
          t.exchange_rate,
          t.tax_treatment,
          t.place_of_supply_region,
          t.place_of_supply_country,
          t.sales_tax_rate_id,
        ],
      );
      await insertItems(tx, ctx.orgId, { quotation_version_id: current.id }, built.lines, built.totals.lines);
      await tx.query(
        "UPDATE quotations SET company_id = $2, contact_id = $3, owner_member_id = $4, updated_by = $5 WHERE id = $1",
        [
          id,
          merged.company_id,
          merged.contact_id ?? null,
          patch.owner_member_id ?? q.owner_member_id,
          ctx.userId,
        ],
      );
      await recordDocEvent(tx, ctx.orgId, {
        documentType: "quotation",
        documentId: id,
        version: current.version,
        event: "updated",
        actorType: "user",
        actorId: ctx.userId,
        at: this.clock.now(),
      });
      await writeAudit(tx, ctx, {
        action: "quotation.updated",
        entityType: "quotation",
        entityId: id,
        changes: {
          version: current.version,
          grand_total: { from: current.grand_total, to: built.totals.grandTotal },
          fields: Object.keys(patch),
        },
      });
      return this.getIn(tx, id);
    });
  }

  /**
   * Send the current version: it is locked from now on, a customer link is issued and, when
   * recipients are given, an email is queued. The link token is returned once and only its
   * hash is stored.
   */
  async send(ctx: RequestContext, id: string, input: SendInput) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { q } = await this.writable(tx, ctx, id, "quotation:send");
      if (q.status !== "draft")
        throw invalidTransition(`A ${q.status} quotation cannot be sent. Revise it first.`);
      const today = await orgToday(tx, this.clock.now());
      if (q.valid_until < today)
        throw validation("The validity date has passed", [
          { field: "valid_until", code: "in_past", message: "Change the validity date before sending" },
        ]);
      const now = this.clock.now();
      const token = newToken();
      const expires = await shareExpiry(tx, q.valid_until);
      await tx.query("UPDATE quotation_versions SET locked_at = $2 WHERE id = $1", [
        q.current_version_id,
        now,
      ]);
      await tx.query(
        `UPDATE quotations SET status = 'sent', sent_at = $2, share_token_hash = $3, share_expires_at = $4, updated_by = $5
          WHERE id = $1`,
        [id, now, hashToken(token), expires, ctx.userId],
      );
      const shareUrl = this.shareUrl(token);
      let emailId: string | null = null;
      if (input.email?.to.length) emailId = await this.queueEmail(tx, ctx, q, input.email, shareUrl);
      await recordDocEvent(tx, ctx.orgId, {
        documentType: "quotation",
        documentId: id,
        version: q.version,
        event: "sent",
        actorType: "user",
        actorId: ctx.userId,
        note: input.email?.to.length ? `Email queued to ${input.email.to.join(", ")}` : "Marked as sent",
        at: now,
      });
      await writeAudit(tx, ctx, {
        action: "quotation.sent",
        entityType: "quotation",
        entityId: id,
        changes: { version: q.version, email_to: input.email?.to ?? [], email_id: emailId },
      });
      await enqueueEvent(tx, ctx, {
        type: "quotation.sent",
        subjectType: "quotation",
        subjectId: id,
        data: { quotation_id: id, number: q.number, version: q.version, grand_total: q.grand_total },
      });
      return {
        quotation: await this.getIn(tx, id),
        share_url: shareUrl,
        email_id: emailId,
        email_status: emailId ? "queued" : null,
      };
    });
  }

  private async queueEmail(
    tx: Tx,
    ctx: RequestContext,
    q: {
      id: string;
      number: string;
      currency: string;
      grand_total: string;
      valid_until: string;
      company_name: string;
    },
    email: NonNullable<SendInput["email"]>,
    shareUrl: string,
  ) {
    const { rows } = await tx.query<{ display_name: string }>(
      "SELECT display_name FROM organizations WHERE id = app_current_org()",
    );
    const org = rows[0]!.display_name;
    const id = newId();
    const body = [
      `Dear ${q.company_name},`,
      "",
      email.message?.trim() || `Please find our quotation ${q.number} below.`,
      "",
      `Quotation: ${q.number}`,
      `Total: ${q.currency} ${q.grand_total}`,
      `Valid until: ${q.valid_until}`,
      "",
      `View, download and accept the quotation: ${shareUrl}`,
      "",
      `Regards,`,
      org,
    ].join("\n");
    await tx.query(
      `INSERT INTO email_messages (id, organization_id, to_addresses, cc_addresses, subject, body_text, related_type, related_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,'quotation',$7,$8)`,
      [
        id,
        ctx.orgId,
        email.to,
        email.cc ?? [],
        email.subject?.trim() || `Quotation ${q.number} from ${org}`,
        body,
        q.id,
        ctx.userId,
      ],
    );
    return id;
  }

  /** Issue a new customer link (the old one stops working). */
  async rotateShareLink(ctx: RequestContext, id: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { q } = await this.writable(tx, ctx, id, "quotation:send");
      if (!["sent", "accepted", "rejected"].includes(q.status))
        throw invalidTransition("Send the quotation first");
      const token = newToken();
      const expires = await shareExpiry(tx, q.valid_until);
      await tx.query("UPDATE quotations SET share_token_hash = $2, share_expires_at = $3 WHERE id = $1", [
        id,
        hashToken(token),
        expires,
      ]);
      await writeAudit(tx, ctx, {
        action: "quotation.share_link_rotated",
        entityType: "quotation",
        entityId: id,
      });
      return { share_url: this.shareUrl(token), expires_at: expires };
    });
  }

  /** New draft version copied from the current one; every earlier version stays as it was. */
  async revise(ctx: RequestContext, id: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { q } = await this.writable(tx, ctx, id, "quotation:write");
      if (!["sent", "rejected"].includes(q.status))
        throw invalidTransition(
          q.status === "draft"
            ? "The draft can be edited directly"
            : `A ${q.status} quotation cannot be revised`,
        );
      const current = await loadVersion(tx, id);
      const { issueDate, validUntil } = await this.resolveDates(tx, ctx, {});
      const input: QuotationInput & { company_id: string } = {
        company_id: q.company_id,
        contact_id: q.contact_id,
        prices_include_tax: current.prices_include_tax,
        ...mergeTaxHeader(current, {}, false),
        document_discount: current.document_discount_type
          ? { type: current.document_discount_type, value: current.document_discount_value }
          : null,
        terms: current.terms,
        notes: current.notes,
      };
      const built = await this.build(
        tx,
        input,
        issueDate,
        current.round_off_enabled,
        itemsToDrafts(current.items),
      );
      const next = current.version + 1;
      const versionId = await this.writeVersion(
        tx,
        ctx,
        id,
        next,
        { ...input, issue_date: issueDate, valid_until: validUntil, round_off: current.round_off_enabled },
        built,
      );
      await tx.query(
        `UPDATE quotations SET current_version_id = $2, status = 'draft', sent_at = NULL, decided_at = NULL, decided_by_name = NULL,
                decision_channel = NULL, rejection_reason = NULL, share_token_hash = NULL, share_expires_at = NULL, updated_by = $3
          WHERE id = $1`,
        [id, versionId, ctx.userId],
      );
      await recordDocEvent(tx, ctx.orgId, {
        documentType: "quotation",
        documentId: id,
        version: next,
        event: "revised",
        actorType: "user",
        actorId: ctx.userId,
        note: `Version ${next} created from version ${current.version} (${q.effective_status})`,
        at: this.clock.now(),
      });
      await writeAudit(tx, ctx, {
        action: "quotation.revised",
        entityType: "quotation",
        entityId: id,
        changes: { from_version: current.version, to_version: next },
      });
      return this.getIn(tx, id);
    });
  }

  private async decide(
    tx: Tx,
    q: Awaited<ReturnType<typeof loadQuotation>>,
    decision: "accepted" | "rejected",
    by: {
      name: string;
      channel: "internal" | "customer_link" | "portal";
      reason?: string | null;
      note?: string | null;
    },
    now: Date,
  ) {
    assertAcceptable(q);
    await tx.query(
      `UPDATE quotations SET status = $2, decided_at = $3, decided_by_name = $4, decision_channel = $5, rejection_reason = $6
        WHERE id = $1`,
      [q.id, decision, now, by.name, by.channel, decision === "rejected" ? by.reason : null],
    );
  }

  async accept(ctx: RequestContext, id: string, input: { accepted_by_name: string; note?: string | null }) {
    return this.internalDecision(ctx, id, "accepted", { name: input.accepted_by_name, note: input.note });
  }

  async reject(ctx: RequestContext, id: string, input: { reason: string; rejected_by_name?: string | null }) {
    return this.internalDecision(ctx, id, "rejected", {
      name: input.rejected_by_name ?? "",
      reason: input.reason,
    });
  }

  /** A salesperson records the customer's answer (phone, email, signed copy). */
  private async internalDecision(
    ctx: RequestContext,
    id: string,
    decision: "accepted" | "rejected",
    by: { name: string; reason?: string | null; note?: string | null },
  ) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { q } = await this.writable(tx, ctx, id, "quotation:send");
      const now = this.clock.now();
      const name = by.name.trim() || q.company_name;
      await this.decide(tx, q, decision, { ...by, name, channel: "internal" }, now);
      await recordDocEvent(tx, ctx.orgId, {
        documentType: "quotation",
        documentId: id,
        version: q.version,
        event: decision,
        actorType: "user",
        actorId: ctx.userId,
        note: [`Recorded on behalf of ${name}`, by.reason, by.note].filter(Boolean).join(". "),
        at: now,
      });
      await writeAudit(tx, ctx, {
        action: `quotation.${decision}`,
        entityType: "quotation",
        entityId: id,
        changes: { version: q.version, by: name, channel: "internal", reason: by.reason ?? null },
      });
      await enqueueEvent(tx, ctx, {
        type: `quotation.${decision}`,
        subjectType: "quotation",
        subjectId: id,
        data: {
          quotation_id: id,
          number: q.number,
          version: q.version,
          grand_total: q.grand_total,
          channel: "internal",
        },
      });
      return this.getIn(tx, id);
    });
  }

  async cancel(ctx: RequestContext, id: string, reason: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { q } = await this.writable(tx, ctx, id, "quotation:write");
      if (!["draft", "sent"].includes(q.status))
        throw invalidTransition(`A ${q.status} quotation cannot be cancelled`);
      await tx.query(
        "UPDATE quotations SET status = 'cancelled', share_token_hash = NULL, updated_by = $2 WHERE id = $1",
        [id, ctx.userId],
      );
      await recordDocEvent(tx, ctx.orgId, {
        documentType: "quotation",
        documentId: id,
        version: q.version,
        event: "cancelled",
        actorType: "user",
        actorId: ctx.userId,
        note: reason,
        at: this.clock.now(),
      });
      await writeAudit(tx, ctx, {
        action: "quotation.cancelled",
        entityType: "quotation",
        entityId: id,
        reason,
      });
      return this.getIn(tx, id);
    });
  }

  // ------------------------------------------------------------------ customer link (no sign-in)
  /** Resolve a share token to its tenant; unknown, rotated or expired links are all "not found". */
  private async resolveShare(token: string): Promise<{ orgId: string; quotationId: string }> {
    const found = await withoutTenant(this.db, async (tx) => {
      const { rows } = await tx.query<{
        organization_id: string;
        quotation_id: string;
        expires_at: Date | null;
      }>("SELECT * FROM app_find_quotation_share($1)", [hashToken(token)]);
      return rows[0];
    });
    if (!found || (found.expires_at && found.expires_at < this.clock.now())) throw notFound("Quotation");
    return { orgId: found.organization_id, quotationId: found.quotation_id };
  }

  /** What the customer sees: the sent version's snapshot and the decision state. No internal fields. */
  async publicView(token: string) {
    const { orgId, quotationId } = await this.resolveShare(token);
    return withTenant(this.db, orgId, (tx) => this.customerView(tx, orgId, quotationId, null));
  }

  /** What a customer may see of a quotation (customer link and portal). */
  private async customerView(tx: Tx, orgId: string, quotationId: string, companyId: string | null) {
    const today = await orgToday(tx, this.clock.now());
    const q = await loadQuotation(tx, quotationId, today);
    if (companyId && (q.company_id !== companyId || q.status === "draft")) throw notFound("Quotation");
    const v = await loadVersion(tx, quotationId);
    const { rows } = await tx.query("SELECT display_name FROM organizations WHERE id = $1", [orgId]);
    return {
      organization: rows[0]!.display_name,
      number: q.number,
      status: q.effective_status,
      version: v.version,
      issue_date: v.issue_date,
      valid_until: v.valid_until,
      currency: v.currency,
      exchange_rate: v.exchange_rate,
      prices_include_tax: v.prices_include_tax,
      tax_regime: v.tax_regime,
      tax_treatment: v.tax_treatment,
      place_of_supply_region: v.place_of_supply_region,
      place_of_supply_country: v.place_of_supply_country,
      supplier: v.supplier,
      customer: v.customer,
      items: v.items.map(
        ({ tax_category_id: _t, product_id: _p, id: _i, ...it }: Record<string, unknown>) => it,
      ),
      subtotal: v.subtotal,
      discount_total: v.discount_total,
      taxable_total: v.taxable_total,
      tax_totals: v.tax_totals,
      tax_total: v.tax_total,
      round_off: v.round_off,
      grand_total: v.grand_total,
      terms: v.terms,
      notes: v.notes,
      decided_at: q.decided_at,
      decided_by_name: q.decided_by_name,
      rejection_reason: q.rejection_reason,
      can_respond: q.status === "sent" && q.effective_status !== "expired",
    };
  }

  async publicPdfData(token: string) {
    const { orgId, quotationId } = await this.resolveShare(token);
    return withTenant(this.db, orgId, async (tx) => {
      const today = await orgToday(tx, this.clock.now());
      return {
        quotation: await loadQuotation(tx, quotationId, today),
        version: await loadVersion(tx, quotationId),
      };
    });
  }

  async publicDecision(
    token: string,
    decision: "accepted" | "rejected",
    input: { name: string; reason?: string | null; note?: string | null },
    client: { requestId: string; ip: string | null; userAgent: string | null },
  ) {
    const { orgId, quotationId } = await this.resolveShare(token);
    await withTenant(this.db, orgId, (tx) =>
      this.customerDecision(tx, orgId, quotationId, decision, input, client, "customer_link"),
    );
    return this.publicView(token);
  }

  // ------------------------------------------------------------------ customer portal
  // The portal module has resolved the signed-in contact's organization and company; these run in
  // its tenant transaction and answer only for that company's quotations that were sent.
  portalView(tx: Tx, orgId: string, companyId: string, quotationId: string) {
    return this.customerView(tx, orgId, quotationId, companyId);
  }

  async portalPdfData(tx: Tx, companyId: string, quotationId: string) {
    const today = await orgToday(tx, this.clock.now());
    const quotation = await loadQuotation(tx, quotationId, today);
    if (quotation.company_id !== companyId || quotation.status === "draft") throw notFound("Quotation");
    return { quotation, version: await loadVersion(tx, quotationId) };
  }

  async portalDecision(
    tx: Tx,
    orgId: string,
    companyId: string,
    quotationId: string,
    decision: "accepted" | "rejected",
    input: { name: string; reason?: string | null; note?: string | null },
    client: { requestId: string; ip: string | null; userAgent: string | null },
  ) {
    await this.customerView(tx, orgId, quotationId, companyId);
    await this.customerDecision(tx, orgId, quotationId, decision, input, client, "portal");
    return this.customerView(tx, orgId, quotationId, companyId);
  }

  private async customerDecision(
    tx: Tx,
    orgId: string,
    quotationId: string,
    decision: "accepted" | "rejected",
    input: { name: string; reason?: string | null; note?: string | null },
    client: { requestId: string; ip: string | null; userAgent: string | null },
    channel: "customer_link" | "portal",
  ) {
    const today = await orgToday(tx, this.clock.now());
    const q = await loadQuotation(tx, quotationId, today, true);
    const now = this.clock.now();
    await this.decide(tx, q, decision, { ...input, channel }, now);
    await recordDocEvent(tx, orgId, {
      documentType: "quotation",
      documentId: quotationId,
      version: q.version,
      event: decision,
      actorType: "customer",
      actorName: input.name,
      note: [input.reason, input.note].filter(Boolean).join(". ") || null,
      at: now,
    });
    await tx.query(
      `INSERT INTO audit_logs (id, organization_id, actor_type, actor_id, action, entity_type, entity_id, changes, reason, request_id, ip, user_agent)
         VALUES ($1, $2, 'portal_customer', NULL, $3, 'quotation', $4, $5, $6, $7, $8, $9)`,
      [
        newId(),
        orgId,
        `quotation.${decision}`,
        quotationId,
        JSON.stringify({ version: q.version, by: input.name, channel }),
        input.reason ?? null,
        client.requestId,
        client.ip,
        client.userAgent,
      ],
    );
    await tx.query(
      `INSERT INTO outbox_events (id, organization_id, event_type, subject_type, subject_id, actor_type, correlation_id, payload)
         VALUES ($1, $2, $3, 'quotation', $4, 'portal_customer', $5, $6)`,
      [
        newId(),
        orgId,
        `quotation.${decision}`,
        quotationId,
        client.requestId,
        JSON.stringify({
          quotation_id: quotationId,
          number: q.number,
          version: q.version,
          grand_total: q.grand_total,
          channel,
        }),
      ],
    );
  }
}
