import { isCountryCode } from "@veyra-sales/country-packs";
import { diff, writeAudit } from "../../../shared/audit.js";
import type { Clock } from "../../../shared/clock.js";
import type { RequestContext } from "../../../shared/context.js";
import { withTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, forbidden, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { enqueueEvent } from "../../../shared/outbox.js";
import { loadGrants } from "../../organization/index.js";
import {
  assertAssignableOwner,
  assertReadable,
  assertWritable,
  canSee,
  cursorFilter,
  decodeCursor,
  domainFromEmail,
  likePattern,
  nextNumber,
  ownerFilter,
  orgCountry,
  ownersFor,
  phoneOrThrow,
  possibleDuplicate,
  regionOrThrow,
  setClause,
  setTags,
  tagFilter,
  toPage,
  withTags,
  type DuplicateCandidate,
} from "./common.js";
import { insertCompany, loadCompany, type CompanyInput } from "./company-service.js";
import { findContactByEmail, insertContact, loadContact } from "./contact-service.js";
import { insertDeal, loadDeal, type DealInput } from "./deal-service.js";
import { parseCsv } from "../../../shared/csv.js";

export const LEAD_STATUSES = ["new", "contacted", "qualified", "unqualified", "converted", "lost"] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

export interface LeadInput {
  first_name: string;
  last_name?: string | null;
  company_name?: string | null;
  email?: string | null;
  phone?: string | null;
  alternate_phone?: string | null;
  job_title?: string | null;
  website?: string | null;
  source?: string | null;
  status?: Exclude<LeadStatus, "converted">;
  industry?: string | null;
  company_size?: string | null;
  country?: string;
  region_code?: string | null;
  city?: string | null;
  description?: string | null;
  score?: number;
  lost_reason?: string | null;
  next_follow_up_at?: string | null;
  owner_member_id?: string;
  tags?: string[];
  confirm_duplicate?: boolean;
}

export const LEAD_COLUMNS = `l.id, l.number, l.first_name, l.last_name, l.company_name, l.email, l.phone, l.alternate_phone,
  l.job_title, l.website, l.source, l.status, l.industry, l.company_size, l.country, l.region_code, l.city, l.description,
  l.score, l.lost_reason, l.last_contacted_at, l.next_follow_up_at, l.owner_member_id, l.converted_at,
  l.converted_company_id, l.converted_contact_id, l.converted_deal_id, l.archived_at, l.created_at, l.updated_at`;

async function loadLead(tx: Tx, id: string, lock = false) {
  const { rows } = await tx.query(
    `SELECT ${LEAD_COLUMNS} FROM leads l WHERE l.id = $1${lock ? " FOR UPDATE" : ""}`,
    [id],
  );
  if (!rows[0]) throw notFound("Lead");
  return rows[0];
}

/** Same email as an open lead or an existing contact; same phone as an open lead. */
async function findLeadDuplicates(
  tx: Tx,
  email: string | null | undefined,
  phone: string | null | undefined,
  exceptId?: string,
) {
  const out: DuplicateCandidate[] = [];
  if (email) {
    const { rows } = await tx.query(
      `SELECT id, number, first_name, last_name FROM leads
        WHERE email::text = $1 AND archived_at IS NULL AND status NOT IN ('converted', 'lost') AND ($2::uuid IS NULL OR id <> $2) LIMIT 3`,
      [email, exceptId ?? null],
    );
    out.push(
      ...rows.map((r) => ({
        type: "lead",
        id: r.id,
        label: `${r.number} ${r.first_name} ${r.last_name ?? ""}`.trim(),
        reason: "Open lead with the same email",
      })),
    );
    const contact = await findContactByEmail(tx, email);
    if (contact)
      out.push({
        type: "contact",
        id: contact.id,
        label: `${contact.first_name} ${contact.last_name ?? ""}`.trim(),
        reason: "Existing contact with the same email",
      });
  }
  if (phone) {
    const { rows } = await tx.query(
      `SELECT id, number, first_name FROM leads
        WHERE phone = $1 AND archived_at IS NULL AND status NOT IN ('converted', 'lost') AND ($2::uuid IS NULL OR id <> $2) LIMIT 3`,
      [phone, exceptId ?? null],
    );
    for (const r of rows)
      if (!out.some((c) => c.id === r.id))
        out.push({
          type: "lead",
          id: r.id,
          label: `${r.number} ${r.first_name}`,
          reason: "Open lead with the same phone",
        });
  }
  return out;
}

/** Country defaults to the organization's; region and phones follow the lead's country. */
async function normalizeLocation<T extends Partial<LeadInput>>(
  tx: Tx,
  input: T,
  before?: { country: string | null },
): Promise<T> {
  const out = { ...input };
  const country = (out.country ?? before?.country ?? (await orgCountry(tx))).toUpperCase();
  if (!isCountryCode(country))
    throw validation("Choose a country", [
      { field: "country", code: "invalid", message: "Choose a country" },
    ]);
  if (out.country !== undefined || !before) out.country = country;
  regionOrThrow(country, out.region_code);
  if ("phone" in out) out.phone = phoneOrThrow(out.phone, country, "phone");
  if ("alternate_phone" in out)
    out.alternate_phone = phoneOrThrow(out.alternate_phone, country, "alternate_phone");
  return out;
}

function validateLeadFields(input: Partial<LeadInput>) {
  if (input.status === "lost" && !input.lost_reason?.trim())
    throw validation("Give a reason for marking the lead lost", [
      { field: "lost_reason", code: "required", message: "Enter why the lead was lost" },
    ]);
}

async function insertLead(tx: Tx, ctx: RequestContext, ownerId: string, input: LeadInput): Promise<string> {
  const id = newId();
  const number = await nextNumber(tx, ctx.orgId, "lead", "LD");
  await tx.query(
    `INSERT INTO leads (id, organization_id, number, first_name, last_name, company_name, email, phone, alternate_phone, job_title,
       website, source, status, industry, company_size, country, region_code, city, description, score, lost_reason,
       next_follow_up_at, owner_member_id, created_by, updated_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$24)`,
    [
      id,
      ctx.orgId,
      number,
      input.first_name,
      input.last_name ?? null,
      input.company_name ?? null,
      input.email ?? null,
      input.phone ?? null,
      input.alternate_phone ?? null,
      input.job_title ?? null,
      input.website ?? null,
      input.source ?? null,
      input.status ?? "new",
      input.industry ?? null,
      input.company_size ?? null,
      input.country,
      input.region_code ?? null,
      input.city ?? null,
      input.description ?? null,
      input.score ?? 0,
      input.status === "lost" ? input.lost_reason : null,
      input.next_follow_up_at ?? null,
      ownerId,
      ctx.userId,
    ],
  );
  if (input.tags?.length) await setTags(tx, ctx.orgId, "lead", id, input.tags);
  const { tags: _t, confirm_duplicate: _c, ...audited } = input;
  await writeAudit(tx, ctx, {
    action: "lead.created",
    entityType: "lead",
    entityId: id,
    changes: { ...audited, number },
  });
  await enqueueEvent(tx, ctx, {
    type: "lead.created",
    subjectType: "lead",
    subjectId: id,
    data: {
      lead_id: id,
      number,
      email: input.email ?? null,
      source: input.source ?? null,
      owner_member_id: ownerId,
    },
  });
  return id;
}

export type ConvertInput = {
  company: { mode: "existing"; id: string } | ({ mode: "new" } & Partial<CompanyInput>);
  contact: { mode: "existing"; id: string } | { mode: "new" };
  deal?: Partial<Omit<DealInput, "company_id" | "primary_contact_id" | "lead_id">> & { name?: string };
  confirm_duplicate?: boolean;
};

export interface LeadListQuery {
  q?: string;
  status?: string;
  source?: string;
  owner_member_id?: string;
  tag?: string;
  follow_up_due?: boolean;
  archived?: boolean;
  limit: number;
  cursor?: string;
}

export const IMPORT_COLUMNS = [
  "first_name",
  "last_name",
  "company_name",
  "email",
  "phone",
  "job_title",
  "website",
  "source",
  "industry",
  "city",
  "country",
  "region_code",
  "description",
] as const;
const MAX_IMPORT_ROWS = 1000;

export class LeadService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  async list(ctx: RequestContext, query: LeadListQuery) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      const owners = await ownersFor(tx, grants, ctx.memberId, "lead:read");
      const params: unknown[] = [];
      const where = [ownerFilter(owners, "l.owner_member_id", params)];
      where.push(query.archived ? "l.archived_at IS NOT NULL" : "l.archived_at IS NULL");
      if (query.q) {
        params.push(likePattern(query.q));
        const p = `$${params.length}`;
        where.push(`(l.first_name || ' ' || coalesce(l.last_name, '') ILIKE ${p} OR l.email::text ILIKE ${p} OR l.phone ILIKE ${p}
                     OR l.company_name ILIKE ${p} OR l.number ILIKE ${p})`);
      }
      for (const col of ["status", "source", "owner_member_id"] as const) {
        if (query[col]) {
          params.push(query[col]);
          where.push(`l.${col} = $${params.length}`);
        }
      }
      if (query.follow_up_due) {
        params.push(this.clock.now());
        where.push(
          `l.next_follow_up_at <= $${params.length} AND l.status NOT IN ('converted', 'lost', 'unqualified')`,
        );
      }
      where.push(tagFilter(query.tag, "lead", "l", params));
      where.push(cursorFilter(decodeCursor(query.cursor), "l", params));
      params.push(query.limit + 1);
      const { rows } = await tx.query(
        `SELECT ${LEAD_COLUMNS} FROM leads l WHERE ${where.join(" AND ")} ORDER BY l.created_at DESC, l.id DESC LIMIT $${params.length}`,
        params,
      );
      const page = toPage(rows, query.limit);
      return { ...page, items: await withTags(tx, "lead", page.items) };
    });
  }

  async get(ctx: RequestContext, id: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      const owners = await ownersFor(tx, grants, ctx.memberId, "lead:read");
      const lead = await loadLead(tx, id);
      assertReadable(owners, lead.owner_member_id, "Lead");
      return (await withTags(tx, "lead", [lead]))[0];
    });
  }

  async create(ctx: RequestContext, raw: LeadInput) {
    validateLeadFields(raw);
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const input = await normalizeLocation(tx, raw);
      const grants = await loadGrants(tx, ctx.memberId);
      grants.require("lead:write");
      const ownerId = input.owner_member_id ?? ctx.memberId;
      await assertAssignableOwner(tx, grants, ctx.memberId, "lead:write", ownerId);
      if (!input.confirm_duplicate) {
        const dups = await findLeadDuplicates(tx, input.email, input.phone);
        if (dups.length) throw possibleDuplicate(dups);
      }
      const id = await insertLead(tx, ctx, ownerId, input);
      return (await withTags(tx, "lead", [await loadLead(tx, id)]))[0];
    });
  }

  async update(ctx: RequestContext, id: string, patch: Partial<LeadInput>) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      const owners = await ownersFor(tx, grants, ctx.memberId, "lead:read");
      const before = await loadLead(tx, id, true);
      assertReadable(owners, before.owner_member_id, "Lead");
      await assertWritable(tx, grants, ctx.memberId, "lead:write", before.owner_member_id);
      if (before.status === "converted")
        throw new AppError(
          "invalid_state_transition",
          "A converted lead is read-only; edit the company, contact or deal instead",
        );
      const { tags, confirm_duplicate, ...raw } = patch;
      const fields = await normalizeLocation(tx, raw, before);
      const nextStatus = fields.status ?? before.status;
      validateLeadFields({
        ...fields,
        status: nextStatus,
        lost_reason: fields.lost_reason ?? before.lost_reason,
      });
      if (nextStatus !== "lost") fields.lost_reason = null;
      if (fields.owner_member_id && fields.owner_member_id !== before.owner_member_id)
        await assertAssignableOwner(tx, grants, ctx.memberId, "lead:write", fields.owner_member_id);
      const emailChanged =
        fields.email && fields.email.toLowerCase() !== String(before.email ?? "").toLowerCase();
      const phoneChanged = fields.phone && fields.phone !== before.phone;
      if (!confirm_duplicate && (emailChanged || phoneChanged)) {
        const dups = await findLeadDuplicates(
          tx,
          emailChanged ? fields.email : null,
          phoneChanged ? fields.phone : null,
          id,
        );
        if (dups.length) throw possibleDuplicate(dups);
      }
      const normalized: Record<string, unknown> = { ...fields };
      if (normalized.next_follow_up_at)
        normalized.next_follow_up_at = new Date(String(normalized.next_follow_up_at));
      const changes = diff(before, normalized);
      // Date objects never compare equal; drop unchanged timestamps.
      for (const [k, v] of Object.entries(changes))
        if (v.from instanceof Date && v.to instanceof Date && v.from.getTime() === v.to.getTime())
          delete changes[k];
      if (Object.keys(changes).length) {
        const set = setClause(changes, ctx.userId);
        await tx.query(`UPDATE leads SET ${set.sql} WHERE id = $1`, [id, ...set.values]);
        await writeAudit(tx, ctx, {
          action: changes.owner_member_id ? "lead.assigned" : "lead.updated",
          entityType: "lead",
          entityId: id,
          changes,
        });
        if (changes.owner_member_id)
          await enqueueEvent(tx, ctx, {
            type: "lead.assigned",
            subjectType: "lead",
            subjectId: id,
            data: { lead_id: id, from: changes.owner_member_id.from, to: changes.owner_member_id.to },
          });
        if (changes.status)
          await enqueueEvent(tx, ctx, {
            type: "lead.status_changed",
            subjectType: "lead",
            subjectId: id,
            data: { lead_id: id, from: changes.status.from, to: changes.status.to },
          });
      }
      if (tags) await setTags(tx, ctx.orgId, "lead", id, tags);
      return (await withTags(tx, "lead", [await loadLead(tx, id)]))[0];
    });
  }

  async setArchived(ctx: RequestContext, id: string, archived: boolean) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      const owners = await ownersFor(tx, grants, ctx.memberId, "lead:read");
      const lead = await loadLead(tx, id, true);
      assertReadable(owners, lead.owner_member_id, "Lead");
      await assertWritable(tx, grants, ctx.memberId, "lead:delete", lead.owner_member_id);
      await tx.query(
        `UPDATE leads SET archived_at = ${archived ? "now()" : "NULL"}, updated_by = $2 WHERE id = $1`,
        [id, ctx.userId],
      );
      await writeAudit(tx, ctx, {
        action: archived ? "lead.archived" : "lead.restored",
        entityType: "lead",
        entityId: id,
      });
      return loadLead(tx, id);
    });
  }

  /**
   * Lead conversion (test scenario 1). One transaction:
   *   qualified lead -> company (existing or new) + contact (existing or new) + optional deal.
   * Duplicates: a new company with an existing GSTIN or a new contact with an existing email is
   * refused (pick the existing record instead); a similar company name or domain needs
   * `confirm_duplicate`. The lead becomes read-only and its activities follow the new records.
   */
  async convert(ctx: RequestContext, id: string, input: ConvertInput) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      const owners = await ownersFor(tx, grants, ctx.memberId, "lead:read");
      const lead = await loadLead(tx, id, true);
      assertReadable(owners, lead.owner_member_id, "Lead");
      await assertWritable(tx, grants, ctx.memberId, "lead:convert", lead.owner_member_id);
      if (lead.archived_at)
        throw new AppError("invalid_state_transition", "Restore the lead before converting it");
      if (lead.status === "converted")
        throw new AppError("invalid_state_transition", "This lead is already converted");
      if (lead.status !== "qualified")
        throw new AppError(
          "invalid_state_transition",
          "Only qualified leads can be converted. Mark the lead qualified first.",
        );

      // ---- company
      let companyId: string;
      if (input.company.mode === "existing") {
        const company = await loadCompany(tx, input.company.id);
        if (!canSee(await ownersFor(tx, grants, ctx.memberId, "company:read"), company.owner_member_id))
          throw notFound("Company");
        if (company.archived_at)
          throw validation("The company is archived", [
            { field: "company.id", code: "archived", message: "Restore the company first" },
          ]);
        companyId = company.id;
      } else {
        if (!grants.scope("company:write")) throw forbidden("You need company:write to create a company");
        const { mode: _m, ...fields } = input.company;
        const name = fields.name ?? lead.company_name ?? `${lead.first_name} ${lead.last_name ?? ""}`.trim();
        companyId = await insertCompany(tx, ctx, grants, {
          ...fields,
          name,
          website:
            fields.website ??
            lead.website ??
            (domainFromEmail(lead.email) ? `https://${domainFromEmail(lead.email)}` : null),
          industry: fields.industry ?? lead.industry,
          company_size: fields.company_size ?? lead.company_size,
          country: fields.country ?? lead.country ?? undefined,
          region_code:
            fields.region_code ??
            (fields.tax_id || (fields.country && fields.country !== lead.country)
              ? undefined
              : lead.region_code),
          owner_member_id: fields.owner_member_id ?? lead.owner_member_id,
          confirm_duplicate: input.confirm_duplicate,
        });
      }

      // ---- contact
      let contactId: string;
      if (input.contact.mode === "existing") {
        const contact = await loadContact(tx, input.contact.id);
        if (!canSee(await ownersFor(tx, grants, ctx.memberId, "contact:read"), contact.owner_member_id))
          throw notFound("Contact");
        if (contact.company_id && contact.company_id !== companyId)
          throw validation("The contact belongs to another company", [
            { field: "contact.id", code: "company_mismatch", message: "Choose a contact of this company" },
          ]);
        if (!contact.company_id)
          await tx.query("UPDATE contacts SET company_id = $2, updated_by = $3 WHERE id = $1", [
            contact.id,
            companyId,
            ctx.userId,
          ]);
        contactId = contact.id;
      } else {
        if (!grants.scope("contact:write")) throw forbidden("You need contact:write to create a contact");
        contactId = await insertContact(tx, ctx, grants, {
          company_id: companyId,
          first_name: lead.first_name,
          last_name: lead.last_name,
          email: lead.email,
          phone: lead.phone,
          job_title: lead.job_title,
          owner_member_id: lead.owner_member_id,
        });
      }

      // ---- deal (optional)
      let dealId: string | null = null;
      if (input.deal) {
        if (!grants.scope("deal:write")) throw forbidden("You need deal:write to create a deal");
        dealId = await insertDeal(
          tx,
          ctx,
          grants,
          {
            ...input.deal,
            name: input.deal.name ?? `${lead.company_name ?? lead.first_name} opportunity`,
            company_id: companyId,
            primary_contact_id: contactId,
            source: input.deal.source ?? lead.source,
            owner_member_id: input.deal.owner_member_id ?? lead.owner_member_id,
            lead_id: id,
          },
          this.clock.now(),
        );
      }

      const now = this.clock.now();
      await tx.query(
        `UPDATE leads SET status = 'converted', converted_at = $2, converted_company_id = $3, converted_contact_id = $4,
                converted_deal_id = $5, updated_by = $6 WHERE id = $1`,
        [id, now, companyId, contactId, dealId, ctx.userId],
      );
      // The lead's history follows the customer: link its activities to the new records.
      await tx.query(
        "UPDATE activities SET contact_id = coalesce(contact_id, $2), company_id = coalesce(company_id, $3), deal_id = coalesce(deal_id, $4) WHERE lead_id = $1",
        [id, contactId, companyId, dealId],
      );
      const result = { lead_id: id, company_id: companyId, contact_id: contactId, deal_id: dealId };
      await writeAudit(tx, ctx, {
        action: "lead.converted",
        entityType: "lead",
        entityId: id,
        changes: result,
      });
      await enqueueEvent(tx, ctx, {
        type: "lead.converted",
        subjectType: "lead",
        subjectId: id,
        data: { ...result, number: lead.number },
      });
      return {
        lead: await loadLead(tx, id),
        company: await loadCompany(tx, companyId),
        contact: await loadContact(tx, contactId),
        deal: dealId ? await loadDeal(tx, dealId) : null,
      };
    });
  }

  /**
   * CSV import of leads (UTF-8 text, header row, max 1,000 rows). Every row is validated first;
   * rows with errors or duplicates (same email/phone as an open lead or contact, or repeated in the
   * file) are reported and skipped. `dry_run` returns the report without writing anything.
   */
  async import(ctx: RequestContext, input: { csv: string; dry_run: boolean; source?: string }) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      grants.require("crm:import");
      grants.require("lead:write");
      const table = parseCsv(input.csv);
      if (table.length < 2) throw validation("The file has no data rows");
      const header = table[0]!.map((h) => h.trim().toLowerCase().replace(/\s+/g, "_"));
      const accepted = [...IMPORT_COLUMNS, "state_code"] as readonly string[];
      const defaultCountry = await orgCountry(tx);
      const unknown = header.filter((h) => h && !accepted.includes(h));
      if (!header.includes("first_name"))
        throw validation("The file needs a first_name column", [
          { field: "csv", code: "missing_column", message: `Columns: ${IMPORT_COLUMNS.join(", ")}` },
        ]);
      const rows = table.slice(1).filter((r) => r.some((c) => c.trim() !== ""));
      if (rows.length > MAX_IMPORT_ROWS) throw validation(`Import at most ${MAX_IMPORT_ROWS} rows at a time`);

      const report: {
        row: number;
        status: "created" | "valid" | "error" | "duplicate";
        messages: string[];
        lead_id?: string;
      }[] = [];
      const seenEmail = new Set<string>();
      const seenPhone = new Set<string>();
      for (const [i, cells] of rows.entries()) {
        const rowNumber = i + 2; // 1-based, after the header
        const rec: Record<string, string | null> = {};
        header.forEach((h, j) => {
          if (accepted.includes(h)) rec[h] = (cells[j] ?? "").trim() || null;
        });
        const messages: string[] = [];
        if (!rec.first_name) messages.push("first_name is required");
        if (rec.first_name && rec.first_name.length > 100)
          messages.push("first_name is longer than 100 characters");
        if (rec.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rec.email)) messages.push("email is not valid");
        // Older templates used state_code for the region.
        rec.region_code ??= rec.state_code ?? null;
        const country = (rec.country ?? defaultCountry).toUpperCase();
        if (!isCountryCode(country)) messages.push("country is not an ISO country code");
        else {
          try {
            regionOrThrow(country, rec.region_code);
          } catch {
            messages.push("region_code is not a region of the country");
          }
          try {
            rec.phone = phoneOrThrow(rec.phone, country, "phone") ?? null;
          } catch {
            messages.push("phone is not a valid phone number");
          }
        }
        if (messages.length) {
          report.push({ row: rowNumber, status: "error", messages });
          continue;
        }
        const email = rec.email?.toLowerCase() ?? null;
        if ((email && seenEmail.has(email)) || (rec.phone && seenPhone.has(rec.phone))) {
          report.push({ row: rowNumber, status: "duplicate", messages: ["Repeated earlier in this file"] });
          continue;
        }
        const dups = await findLeadDuplicates(tx, email, rec.phone);
        if (dups.length) {
          report.push({
            row: rowNumber,
            status: "duplicate",
            messages: dups.map((d) => `${d.reason}: ${d.label}`),
          });
          continue;
        }
        if (email) seenEmail.add(email);
        if (rec.phone) seenPhone.add(rec.phone);
        if (input.dry_run) {
          report.push({ row: rowNumber, status: "valid", messages: [] });
          continue;
        }
        const leadId = await insertLead(tx, ctx, ctx.memberId, {
          first_name: rec.first_name!,
          last_name: rec.last_name,
          company_name: rec.company_name,
          email,
          phone: rec.phone,
          job_title: rec.job_title,
          website: rec.website,
          source: rec.source ?? input.source ?? "import",
          industry: rec.industry,
          city: rec.city,
          country,
          region_code: rec.region_code,
          description: rec.description,
        });
        report.push({ row: rowNumber, status: "created", messages: [], lead_id: leadId });
      }
      const count = (s: string) => report.filter((r) => r.status === s).length;
      const summary = {
        dry_run: input.dry_run,
        total_rows: rows.length,
        created: count("created"),
        valid: count("valid"),
        errors: count("error"),
        duplicates: count("duplicate"),
        ignored_columns: unknown,
      };
      if (!input.dry_run)
        await writeAudit(tx, ctx, {
          action: "lead.imported",
          entityType: "lead",
          entityId: null,
          changes: summary,
        });
      return { summary, rows: report };
    });
  }
}
