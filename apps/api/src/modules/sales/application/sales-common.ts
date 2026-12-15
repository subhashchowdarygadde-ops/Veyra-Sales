import { getCountryPack } from "@veyra-sales/country-packs";
import { financialYearOf, renderDocumentNumber } from "@veyra-sales/money";
import type { Tx } from "../../../shared/db.js";
import { newId } from "../../../shared/ids.js";

export interface SalesSettings {
  quotation_prefix: string;
  sales_order_prefix: string;
  quotation_validity_days: number;
  default_terms: string | null;
  round_off_to_whole: boolean;
  number_pattern: string;
  sales_orders_enabled: boolean;
}

/** Numbering rules for an organization: its pattern and the country pack's length limit. */
export interface Numbering {
  pattern: string;
  maxLength: number;
}

export function numberMaxLength(country: string): number {
  return getCountryPack(country).numbering.maxLength;
}

export async function loadSettings(
  tx: Tx,
  orgId: string,
): Promise<SalesSettings & { fy_start_month: number; number_max_length: number }> {
  await tx.query("INSERT INTO sales_settings (organization_id) VALUES ($1) ON CONFLICT DO NOTHING", [orgId]);
  const { rows } = await tx.query(
    `SELECT s.quotation_prefix, s.sales_order_prefix, s.quotation_validity_days, s.default_terms, s.round_off_to_whole,
            s.number_pattern, s.sales_orders_enabled, o.fy_start_month, o.country
       FROM sales_settings s JOIN organizations o ON o.id = s.organization_id WHERE s.organization_id = $1`,
    [orgId],
  );
  const { country, ...settings } = rows[0]!;
  return { ...settings, number_max_length: numberMaxLength(country) };
}

/**
 * Next document number, rendered from the organization's pattern (e.g. {PREFIX}/{FY}/{SEQ} gives
 * QT/26-27/00001). Sequences restart every financial year unless `continuous`, and are gapless
 * within committed transactions (the counter row is locked by the upsert). The length limit comes
 * from the country pack (16 characters under India GST, CGST Rule 46(b)); the sequence is padded
 * to 5 digits, or fewer when the rest of the number leaves less room.
 */
export async function nextDocumentNumber(
  tx: Tx,
  orgId: string,
  kind: "quotation" | "sales_order" | "invoice" | "credit_note" | "receipt",
  prefix: string,
  date: string,
  fyStartMonth: number,
  numbering: Numbering,
  options: { startAt?: number; continuous?: boolean } = {},
): Promise<string> {
  const fy = financialYearOf(date, fyStartMonth);
  // The upsert takes a row lock on the counter, so concurrent transactions queue here and each
  // gets the next value; a rolled-back transaction gives its value back (no gaps among committed rows).
  const start = options.startAt ?? 1;
  const { rows } = await tx.query<{ value: string }>(
    `INSERT INTO record_sequences (organization_id, entity, next_value) VALUES ($1, $2, $3::bigint + 1)
     ON CONFLICT (organization_id, entity) DO UPDATE SET next_value = record_sequences.next_value + 1
     RETURNING next_value - 1 AS value`,
    [orgId, options.continuous ? `${kind}:all` : `${kind}:${fy}`, start],
  );
  const base = { pattern: numbering.pattern, prefix, date, fyStartMonth, maxLength: Number.MAX_SAFE_INTEGER };
  const fixedLength = renderDocumentNumber({ ...base, sequence: 1, padding: 1 }).length - 1;
  const padding = Math.max(1, Math.min(5, numbering.maxLength - fixedLength));
  return renderDocumentNumber({
    ...base,
    maxLength: numbering.maxLength,
    sequence: Number(rows[0]!.value),
    padding,
  });
}

export { financialYearOf };

/** Add whole days to a YYYY-MM-DD date without going through local time. */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export interface DocEvent {
  documentType: "quotation" | "sales_order" | "invoice" | "credit_note" | "payment";
  documentId: string;
  version?: number | null;
  event: string;
  actorType: "user" | "customer" | "system";
  actorId?: string | null;
  actorName?: string | null;
  note?: string | null;
  at: Date;
}

export async function recordDocEvent(tx: Tx, orgId: string, e: DocEvent) {
  await tx.query(
    `INSERT INTO document_events (id, organization_id, document_type, document_id, version, event, actor_type, actor_id,
       actor_name, note, occurred_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [
      newId(),
      orgId,
      e.documentType,
      e.documentId,
      e.version ?? null,
      e.event,
      e.actorType,
      e.actorId ?? null,
      e.actorName ?? null,
      e.note ?? null,
      e.at,
    ],
  );
}

export async function docEvents(tx: Tx, documentId: string) {
  const { rows } = await tx.query(
    `SELECT e.id, e.document_type, e.version, e.event, e.actor_type, e.actor_id,
            coalesce(e.actor_name, u.name) AS actor_name, e.note, e.occurred_at
       FROM document_events e LEFT JOIN users u ON e.actor_type = 'user' AND u.id = e.actor_id
      WHERE e.document_id = $1 ORDER BY e.occurred_at, e.id`,
    [documentId],
  );
  return rows;
}
