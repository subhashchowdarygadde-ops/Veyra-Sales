import { financialYearOf, formatDocumentNumber } from "@veyra-sales/money";
import type { Tx } from "../../../shared/db.js";
import { newId } from "../../../shared/ids.js";

export interface SalesSettings {
  quotation_prefix: string;
  sales_order_prefix: string;
  quotation_validity_days: number;
  default_terms: string | null;
  round_off_to_rupee: boolean;
  sales_orders_enabled: boolean;
}

export async function loadSettings(
  tx: Tx,
  orgId: string,
): Promise<SalesSettings & { fy_start_month: number }> {
  await tx.query("INSERT INTO sales_settings (organization_id) VALUES ($1) ON CONFLICT DO NOTHING", [orgId]);
  const { rows } = await tx.query(
    `SELECT s.quotation_prefix, s.sales_order_prefix, s.quotation_validity_days, s.default_terms, s.round_off_to_rupee,
            s.sales_orders_enabled, o.fy_start_month
       FROM sales_settings s JOIN organizations o ON o.id = s.organization_id WHERE s.organization_id = $1`,
    [orgId],
  );
  return rows[0]!;
}

/**
 * Document number per financial year, e.g. QT/26-27/00001. Sequences restart every financial year
 * and are gapless within committed transactions (the counter row is locked by the upsert).
 * At most 16 characters (CGST Rule 46(b) applies to invoices; quotations follow the same format).
 */
export async function nextDocumentNumber(
  tx: Tx,
  orgId: string,
  kind: "quotation" | "sales_order" | "invoice" | "credit_note" | "receipt",
  prefix: string,
  date: string,
  fyStartMonth: number,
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
  const head = `${prefix}/${fy.length === 7 ? fy.slice(2) : fy}/`;
  return formatDocumentNumber(head, Number(rows[0]!.value), Math.min(5, 16 - head.length));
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
