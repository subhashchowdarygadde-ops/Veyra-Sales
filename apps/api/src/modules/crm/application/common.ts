import { getCountryPack, normalizePhone } from "@veyra-sales/country-packs";
import { Decimal, getCurrency, isSupportedCurrency } from "@veyra-sales/money";
import type { Tx } from "../../../shared/db.js";
import { AppError, forbidden, notFound, validation, type ErrorDetail } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { visibleOwnerIds, type Grants } from "../../organization/index.js";

/**
 * Shared CRM helpers: record scope, numbering, pagination, tags, duplicate hints.
 *
 * Record scope (docs/integration-contracts/authorization-contract.md):
 *   - `owners === null`  -> the caller may see every record of the organization (scope "all")
 *   - `owners = [...]`   -> only records whose owner is in the list (scope "own" or "team")
 * A record outside the caller's read scope is reported as 404, never 403, so ids cannot be probed.
 */
export type Owners = string[] | null;

export async function ownersFor(
  tx: Tx,
  grants: Grants,
  memberId: string,
  permission: string,
): Promise<Owners> {
  return visibleOwnerIds(tx, memberId, grants.require(permission));
}

export function canSee(owners: Owners, ownerMemberId: string): boolean {
  return owners === null || owners.includes(ownerMemberId);
}

/** 404 unless the record is inside the read scope. */
export function assertReadable(owners: Owners, ownerMemberId: string, what: string): void {
  if (!canSee(owners, ownerMemberId)) throw notFound(what);
}

/** 403 unless the caller's write scope covers the record's owner. */
export async function assertWritable(
  tx: Tx,
  grants: Grants,
  memberId: string,
  permission: string,
  ownerMemberId: string,
): Promise<void> {
  const owners = await ownersFor(tx, grants, memberId, permission);
  if (!canSee(owners, ownerMemberId)) throw forbidden(`Your ${permission} access does not cover this record`);
}

/**
 * A new or changed owner must be an active member. Assigning to yourself needs the write
 * permission; assigning to someone else needs the entity's assign permission, whose record scope
 * says who that may be (team: someone in the caller's teams, all: anyone).
 */
export async function assertAssignableOwner(
  tx: Tx,
  grants: Grants,
  memberId: string,
  permission: string,
  ownerMemberId: string,
): Promise<void> {
  const { rows } = await tx.query("SELECT 1 FROM organization_members WHERE id = $1 AND status = 'active'", [
    ownerMemberId,
  ]);
  if (!rows[0])
    throw validation("Owner is not an active member", [
      { field: "owner_member_id", code: "invalid_owner", message: "Choose an active member" },
    ]);
  if (ownerMemberId === memberId) {
    // Taking a record yourself only needs the write permission (whose scope always covers you).
    grants.require(permission);
    return;
  }
  // Handing a record to someone else needs "<entity>:assign"; its scope decides who they may be.
  const assign = `${permission.split(":")[0]}:assign`;
  if (!grants.has(assign)) throw forbidden("You are not allowed to assign records to other people");
  const owners = await ownersFor(tx, grants, memberId, assign);
  if (!canSee(owners, ownerMemberId))
    throw forbidden("You can only assign records to members within your access scope");
}

/** SQL fragment restricting `column` to the owner list; pushes the parameter. */
export function ownerFilter(owners: Owners, column: string, params: unknown[]): string {
  if (owners === null) return "TRUE";
  params.push(owners);
  return `${column} = ANY($${params.length}::uuid[])`;
}

/** Next human-readable number for an entity, e.g. LD-00001. Gapless per organization within commits. */
export async function nextNumber(tx: Tx, orgId: string, entity: string, prefix: string): Promise<string> {
  const { rows } = await tx.query<{ value: string }>(
    `INSERT INTO record_sequences (organization_id, entity, next_value) VALUES ($1, $2, 2)
     ON CONFLICT (organization_id, entity) DO UPDATE SET next_value = record_sequences.next_value + 1
     RETURNING next_value - 1 AS value`,
    [orgId, entity],
  );
  return `${prefix}-${String(rows[0]!.value).padStart(5, "0")}`;
}

// ------------------------------------------------------------------ keyset pagination
export interface Page<T> {
  items: T[];
  has_more: boolean;
  next_cursor: string | null;
}

export interface CursorKey {
  t: string;
  id: string;
}

export function decodeCursor(cursor: string | undefined): CursorKey | null {
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (typeof parsed.t !== "string" || typeof parsed.id !== "string") throw new Error("bad cursor");
    return parsed;
  } catch {
    throw validation("Invalid cursor", [
      { field: "cursor", code: "invalid_cursor", message: "Cursor is not valid" },
    ]);
  }
}

/** Rows must be ordered by (created_at DESC, id DESC) and fetched with limit + 1. */
export function toPage<T extends { id: string; created_at: Date }>(rows: T[], limit: number): Page<T> {
  const hasMore = rows.length > limit;
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return {
    items,
    has_more: hasMore,
    next_cursor:
      hasMore && last
        ? Buffer.from(JSON.stringify({ t: last.created_at.toISOString(), id: last.id })).toString("base64url")
        : null,
  };
}

export function cursorFilter(cursor: CursorKey | null, alias: string, params: unknown[]): string {
  if (!cursor) return "TRUE";
  params.push(cursor.t, cursor.id);
  return `(${alias}.created_at, ${alias}.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`;
}

/** Escape LIKE wildcards in user search text. */
export function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
}

// ------------------------------------------------------------------ partial updates
/** Builds `SET a = $2, b = $3` for the given changed columns; $1 is the row id. */
export function setClause(changes: Record<string, { from: unknown; to: unknown }>, userId: string) {
  const cols = Object.keys(changes);
  const values: unknown[] = cols.map((c) => changes[c]!.to);
  const sets = cols.map((c, i) => `${c} = $${i + 2}`);
  values.push(userId);
  sets.push(`updated_by = $${values.length + 1}`);
  return { sql: sets.join(", "), values };
}

// ------------------------------------------------------------------ tags
export type TaggableType = "lead" | "contact" | "company" | "deal";

export async function setTags(
  tx: Tx,
  orgId: string,
  entityType: TaggableType,
  entityId: string,
  names: string[],
): Promise<void> {
  const unique = [...new Map(names.map((n) => [n.trim().toLowerCase(), n.trim()])).values()].filter(Boolean);
  await tx.query("DELETE FROM entity_tags WHERE entity_type = $1 AND entity_id = $2", [entityType, entityId]);
  for (const name of unique) {
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO tags (id, organization_id, name) VALUES ($1, $2, $3)
       ON CONFLICT (organization_id, name) DO UPDATE SET name = tags.name RETURNING id`,
      [newId(), orgId, name],
    );
    await tx.query(
      "INSERT INTO entity_tags (organization_id, tag_id, entity_type, entity_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING",
      [orgId, rows[0]!.id, entityType, entityId],
    );
  }
}

export async function tagsFor(
  tx: Tx,
  entityType: TaggableType,
  ids: string[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!ids.length) return out;
  const { rows } = await tx.query<{ entity_id: string; name: string }>(
    `SELECT et.entity_id, t.name FROM entity_tags et JOIN tags t ON t.id = et.tag_id
      WHERE et.entity_type = $1 AND et.entity_id = ANY($2::uuid[]) ORDER BY t.name`,
    [entityType, ids],
  );
  for (const r of rows) out.set(r.entity_id, [...(out.get(r.entity_id) ?? []), r.name]);
  return out;
}

export async function withTags<T extends { id: string }>(
  tx: Tx,
  entityType: TaggableType,
  rows: T[],
): Promise<(T & { tags: string[] })[]> {
  const tags = await tagsFor(
    tx,
    entityType,
    rows.map((r) => r.id),
  );
  return rows.map((r) => ({ ...r, tags: tags.get(r.id) ?? [] }));
}

export function tagFilter(
  tag: string | undefined,
  entityType: TaggableType,
  alias: string,
  params: unknown[],
) {
  if (!tag) return "TRUE";
  params.push(entityType, tag);
  return `EXISTS (SELECT 1 FROM entity_tags et JOIN tags t ON t.id = et.tag_id
                  WHERE et.entity_type = $${params.length - 1} AND et.entity_id = ${alias}.id AND t.name = $${params.length})`;
}

// ------------------------------------------------------------------ duplicates
const FREE_MAIL = new Set([
  "gmail.com",
  "googlemail.com",
  "yahoo.com",
  "yahoo.co.in",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "icloud.com",
  "rediffmail.com",
  "proton.me",
  "protonmail.com",
  "zoho.com",
  "aol.com",
]);

/** Company domain from a website URL ("https://www.Acme.in/x" -> "acme.in"). */
export function domainFromWebsite(website: string | null | undefined): string | null {
  if (!website) return null;
  try {
    const url = new URL(/^[a-z]+:\/\//i.test(website) ? website : `https://${website}`);
    return url.hostname.toLowerCase().replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}

/** Company domain from a business email; free-mail providers say nothing about the company. */
export function domainFromEmail(email: string | null | undefined): string | null {
  const domain = email?.split("@")[1]?.toLowerCase();
  return domain && !FREE_MAIL.has(domain) ? domain : null;
}

export interface DuplicateCandidate {
  type: string;
  id: string;
  label: string;
  reason: string;
}

/**
 * Soft duplicates block the write with 409 `possible_duplicate` unless the client resends with
 * `confirm_duplicate: true`. Hard duplicates (same GSTIN, same contact email) are never allowed.
 */
export function possibleDuplicate(candidates: DuplicateCandidate[]): AppError {
  return new AppError(
    "conflict",
    "This looks like a record that already exists",
    candidates.map<ErrorDetail>((c) => ({
      code: "possible_duplicate",
      message: c.reason,
      ref: { type: c.type, id: c.id, label: c.label },
    })),
  );
}

export function hardDuplicate(field: string, message: string, candidate: DuplicateCandidate): AppError {
  return new AppError("conflict", message, [
    {
      field,
      code: "duplicate",
      message: candidate.reason,
      ref: { type: candidate.type, id: candidate.id, label: candidate.label },
    },
  ]);
}

/** Companies that look like `name` / `domain`; used by company create and lead conversion. */
export async function findSimilarCompanies(
  tx: Tx,
  name: string,
  domain: string | null,
): Promise<DuplicateCandidate[]> {
  const { rows } = await tx.query<{ id: string; name: string; same_domain: boolean }>(
    `SELECT id, name, ($2::text IS NOT NULL AND domain = $2) AS same_domain
       FROM companies
      WHERE archived_at IS NULL
        AND (similarity(lower(name), lower($1)) >= 0.6 OR ($2::text IS NOT NULL AND domain = $2))
      ORDER BY similarity(lower(name), lower($1)) DESC
      LIMIT 5`,
    [name, domain],
  );
  return rows.map((r) => ({
    type: "company",
    id: r.id,
    label: r.name,
    reason: r.same_domain ? "Same website domain" : "Similar company name",
  }));
}

/** The current organization's country (default for new records' country and phone numbers). */
export async function orgCountry(tx: Tx): Promise<string> {
  const { rows } = await tx.query("SELECT country FROM organizations WHERE id = app_current_org()");
  return rows[0].country;
}

/**
 * Phone numbers are stored in E.164 (+971501234567). A number typed without a country code is read
 * in `country`. Anything libphonenumber cannot read as a valid number is rejected.
 */
export function phoneOrThrow(value: string | null | undefined, country: string, field: string) {
  if (value === undefined || value === null || value === "") return value;
  const result = normalizePhone(value, country);
  if (!result.valid)
    throw validation("Enter a valid phone number", [
      {
        field,
        code: "invalid_phone",
        message: "Enter a valid phone number, with the country code if it is abroad",
      },
    ]);
  return result.e164;
}

/** A region code must come from the country's list when it has one (GST states, US states, emirates). */
export function regionOrThrow(country: string, region: string | null | undefined, field = "region_code") {
  if (!region) return;
  const pack = getCountryPack(country);
  if (pack.address.regions && !pack.address.regions.some((r) => r.code === region))
    throw validation(`Choose a valid ${pack.address.regionLabel.toLowerCase()}`, [
      { field, code: "invalid_state", message: `Choose a valid ${pack.address.regionLabel.toLowerCase()}` },
    ]);
}

/** Money arrives as a decimal string and is never parsed to a float. */
/** An amount at the currency's precision (2 decimals unless the currency says otherwise). */
export function normalizeMoney(
  value: string | undefined,
  field: string,
  currency?: string,
): string | undefined {
  if (value === undefined) return undefined;
  let d: Decimal;
  try {
    d = new Decimal(value);
  } catch {
    throw validation("Enter an amount", [
      { field, code: "invalid_amount", message: "Enter an amount such as 125000.00" },
    ]);
  }
  const mu = currency && isSupportedCurrency(currency) ? getCurrency(currency).minorUnits : 2;
  if (!d.isFinite() || d.isNegative() || d.decimalPlaces() > mu || d.greaterThan("999999999999999"))
    throw validation(`Enter a positive amount with at most ${mu} decimals`, [
      { field, code: "invalid_amount", message: `Enter a positive amount with at most ${mu} decimals` },
    ]);
  return d.toFixed(mu);
}
