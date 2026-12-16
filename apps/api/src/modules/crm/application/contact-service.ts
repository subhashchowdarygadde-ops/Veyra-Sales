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
  hardDuplicate,
  likePattern,
  ownerFilter,
  orgCountry,
  ownersFor,
  phoneOrThrow,
  setClause,
  setTags,
  tagFilter,
  toPage,
  withTags,
} from "./common.js";

export interface ContactInput {
  company_id?: string | null;
  first_name: string;
  last_name?: string | null;
  email?: string | null;
  phone?: string | null;
  job_title?: string | null;
  department?: string | null;
  linkedin_url?: string | null;
  is_primary?: boolean;
  description?: string | null;
  owner_member_id?: string;
  tags?: string[];
}

export const CONTACT_COLUMNS = `ct.id, ct.company_id, ct.first_name, ct.last_name, ct.email, ct.phone, ct.job_title, ct.department,
  ct.linkedin_url, ct.is_primary, ct.description, ct.owner_member_id, ct.archived_at, ct.created_at, ct.updated_at,
  (SELECT name FROM companies co WHERE co.id = ct.company_id) AS company_name`;

export async function loadContact(tx: Tx, id: string) {
  const { rows } = await tx.query(`SELECT ${CONTACT_COLUMNS} FROM contacts ct WHERE ct.id = $1`, [id]);
  if (!rows[0]) throw notFound("Contact");
  return rows[0];
}

async function assertCompanyExists(tx: Tx, companyId: string) {
  const { rows } = await tx.query("SELECT archived_at FROM companies WHERE id = $1", [companyId]);
  if (!rows[0])
    throw validation("Company does not exist", [
      { field: "company_id", code: "not_found", message: "Choose an existing company" },
    ]);
  if (rows[0].archived_at)
    throw validation("Company is archived", [
      { field: "company_id", code: "archived", message: "Restore the company first" },
    ]);
}

/** Contact email is a hard duplicate: one person, one contact record per organization. */
export async function findContactByEmail(tx: Tx, email: string, exceptId?: string) {
  const { rows } = await tx.query(
    "SELECT id, first_name, last_name, email FROM contacts WHERE email::text = $1 AND archived_at IS NULL AND ($2::uuid IS NULL OR id <> $2)",
    [email, exceptId ?? null],
  );
  return rows[0] ?? null;
}

/** A contact's phone is read in its company's country, else the organization's. */
async function contactCountry(tx: Tx, companyId: string | null | undefined): Promise<string> {
  if (companyId) {
    const { rows } = await tx.query("SELECT country FROM companies WHERE id = $1", [companyId]);
    if (rows[0]) return rows[0].country;
  }
  return orgCountry(tx);
}

export async function insertContact(
  tx: Tx,
  ctx: RequestContext,
  grants: Grants,
  input: ContactInput,
): Promise<string> {
  const ownerId = input.owner_member_id ?? ctx.memberId;
  await assertAssignableOwner(tx, grants, ctx.memberId, "contact:write", ownerId);
  if (input.company_id) await assertCompanyExists(tx, input.company_id);
  if (input.email) {
    const existing = await findContactByEmail(tx, input.email);
    if (existing)
      throw hardDuplicate("email", "A contact with this email already exists", {
        type: "contact",
        id: existing.id,
        label: [existing.first_name, existing.last_name].filter(Boolean).join(" "),
        reason: "Same email address",
      });
  }
  // The first contact of a company becomes its primary contact.
  let isPrimary = input.is_primary ?? false;
  if (input.company_id) {
    const { rows } = await tx.query(
      "SELECT 1 FROM contacts WHERE company_id = $1 AND is_primary AND archived_at IS NULL",
      [input.company_id],
    );
    if (!rows[0] && input.is_primary === undefined) isPrimary = true;
    if (rows[0] && isPrimary)
      await tx.query("UPDATE contacts SET is_primary = false WHERE company_id = $1 AND is_primary", [
        input.company_id,
      ]);
  } else if (isPrimary) {
    throw validation("Only a contact linked to a company can be its primary contact");
  }
  const id = newId();
  try {
    await tx.query(
      `INSERT INTO contacts (id, organization_id, company_id, first_name, last_name, email, phone, job_title, department,
         linkedin_url, is_primary, description, owner_member_id, created_by, updated_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$14)`,
      [
        id,
        ctx.orgId,
        input.company_id ?? null,
        input.first_name,
        input.last_name ?? null,
        input.email ?? null,
        phoneOrThrow(input.phone, await contactCountry(tx, input.company_id), "phone") ?? null,
        input.job_title ?? null,
        input.department ?? null,
        input.linkedin_url ?? null,
        isPrimary,
        input.description ?? null,
        ownerId,
        ctx.userId,
      ],
    );
  } catch (err) {
    if (isUniqueViolation(err, "contacts_email_uniq"))
      throw new AppError("conflict", "A contact with this email already exists");
    throw err;
  }
  if (input.tags?.length) await setTags(tx, ctx.orgId, "contact", id, input.tags);
  const { tags: _t, ...audited } = input;
  await writeAudit(tx, ctx, {
    action: "contact.created",
    entityType: "contact",
    entityId: id,
    changes: audited,
  });
  await enqueueEvent(tx, ctx, {
    type: "contact.created",
    subjectType: "contact",
    subjectId: id,
    data: {
      contact_id: id,
      company_id: input.company_id ?? null,
      email: input.email ?? null,
      owner_member_id: ownerId,
    },
  });
  return id;
}

export interface ContactListQuery {
  q?: string;
  company_id?: string;
  owner_member_id?: string;
  tag?: string;
  archived?: boolean;
  limit: number;
  cursor?: string;
}

export class ContactService {
  constructor(private readonly db: Db) {}

  async list(ctx: RequestContext, query: ContactListQuery) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      const owners = await ownersFor(tx, grants, ctx.memberId, "contact:read");
      const params: unknown[] = [];
      const where = [ownerFilter(owners, "ct.owner_member_id", params)];
      where.push(query.archived ? "ct.archived_at IS NOT NULL" : "ct.archived_at IS NULL");
      if (query.q) {
        params.push(likePattern(query.q));
        const p = `$${params.length}`;
        where.push(
          `(ct.first_name || ' ' || coalesce(ct.last_name, '') ILIKE ${p} OR ct.email::text ILIKE ${p} OR ct.phone ILIKE ${p})`,
        );
      }
      for (const col of ["company_id", "owner_member_id"] as const) {
        if (query[col]) {
          params.push(query[col]);
          where.push(`ct.${col} = $${params.length}`);
        }
      }
      where.push(tagFilter(query.tag, "contact", "ct", params));
      where.push(cursorFilter(decodeCursor(query.cursor), "ct", params));
      params.push(query.limit + 1);
      const { rows } = await tx.query(
        `SELECT ${CONTACT_COLUMNS} FROM contacts ct WHERE ${where.join(" AND ")}
          ORDER BY ct.created_at DESC, ct.id DESC LIMIT $${params.length}`,
        params,
      );
      const page = toPage(rows, query.limit);
      return { ...page, items: await withTags(tx, "contact", page.items) };
    });
  }

  async get(ctx: RequestContext, id: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      const owners = await ownersFor(tx, grants, ctx.memberId, "contact:read");
      const contact = await loadContact(tx, id);
      assertReadable(owners, contact.owner_member_id, "Contact");
      return (await withTags(tx, "contact", [contact]))[0];
    });
  }

  async create(ctx: RequestContext, input: ContactInput) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      grants.require("contact:write");
      const id = await insertContact(tx, ctx, grants, input);
      return (await withTags(tx, "contact", [await loadContact(tx, id)]))[0];
    });
  }

  async update(ctx: RequestContext, id: string, patch: Partial<ContactInput>) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      const owners = await ownersFor(tx, grants, ctx.memberId, "contact:read");
      const { rows } = await tx.query("SELECT * FROM contacts WHERE id = $1 FOR UPDATE", [id]);
      const before = rows[0];
      if (!before) throw notFound("Contact");
      assertReadable(owners, before.owner_member_id, "Contact");
      await assertWritable(tx, grants, ctx.memberId, "contact:write", before.owner_member_id);
      const { tags, ...fields } = patch;
      if (fields.phone)
        fields.phone = phoneOrThrow(
          fields.phone,
          await contactCountry(tx, fields.company_id === undefined ? before.company_id : fields.company_id),
          "phone",
        );
      if (fields.owner_member_id && fields.owner_member_id !== before.owner_member_id)
        await assertAssignableOwner(tx, grants, ctx.memberId, "contact:write", fields.owner_member_id);
      if (fields.company_id && fields.company_id !== before.company_id)
        await assertCompanyExists(tx, fields.company_id);
      if (fields.email && fields.email.toLowerCase() !== String(before.email ?? "").toLowerCase()) {
        const existing = await findContactByEmail(tx, fields.email, id);
        if (existing)
          throw hardDuplicate("email", "A contact with this email already exists", {
            type: "contact",
            id: existing.id,
            label: existing.first_name,
            reason: "Same email address",
          });
      }
      const companyId = fields.company_id === undefined ? before.company_id : fields.company_id;
      if (fields.is_primary) {
        if (!companyId) throw validation("Only a contact linked to a company can be its primary contact");
        await tx.query(
          "UPDATE contacts SET is_primary = false WHERE company_id = $1 AND is_primary AND id <> $2",
          [companyId, id],
        );
      }
      if (
        fields.company_id !== undefined &&
        fields.company_id !== before.company_id &&
        before.is_primary &&
        fields.is_primary === undefined
      )
        fields.is_primary = false;
      const changes = diff(before, fields);
      if (Object.keys(changes).length) {
        const set = setClause(changes, ctx.userId);
        try {
          await tx.query(`UPDATE contacts SET ${set.sql} WHERE id = $1`, [id, ...set.values]);
        } catch (err) {
          if (isUniqueViolation(err, "contacts_email_uniq"))
            throw new AppError("conflict", "A contact with this email already exists");
          throw err;
        }
        await writeAudit(tx, ctx, {
          action: "contact.updated",
          entityType: "contact",
          entityId: id,
          changes,
        });
      }
      if (tags) await setTags(tx, ctx.orgId, "contact", id, tags);
      return (await withTags(tx, "contact", [await loadContact(tx, id)]))[0];
    });
  }

  async setArchived(ctx: RequestContext, id: string, archived: boolean) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const grants = await loadGrants(tx, ctx.memberId);
      const owners = await ownersFor(tx, grants, ctx.memberId, "contact:read");
      const contact = await loadContact(tx, id);
      assertReadable(owners, contact.owner_member_id, "Contact");
      await assertWritable(tx, grants, ctx.memberId, "contact:write", contact.owner_member_id);
      if (!archived && contact.email && (await findContactByEmail(tx, contact.email, id)))
        throw new AppError("conflict", "Another active contact already uses this email");
      await tx.query(
        `UPDATE contacts SET archived_at = ${archived ? "now()" : "NULL"}, is_primary = CASE WHEN $3 THEN false ELSE is_primary END, updated_by = $2 WHERE id = $1`,
        [id, ctx.userId, archived],
      );
      await writeAudit(tx, ctx, {
        action: archived ? "contact.archived" : "contact.restored",
        entityType: "contact",
        entityId: id,
      });
      return loadContact(tx, id);
    });
  }
}
