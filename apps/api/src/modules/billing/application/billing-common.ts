import { getCountryPack } from "@veyra-sales/country-packs";
import {
  Decimal,
  computeBalanceDue,
  formatFixed,
  getCurrency,
  settlementStatus,
  type InvoiceStatus,
} from "@veyra-sales/money";
import { withoutTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, notFound, validation } from "../../../shared/errors.js";
import { hashToken, newId, newToken } from "../../../shared/ids.js";
import { loadItems } from "../../sales/index.js";

/**
 * Shared billing helpers: settings, invoice loading, the settlement recalculation that keeps the
 * invoice's cached amounts in step with the ledger, customer links and queued email.
 */
export interface BillingSettings {
  invoice_prefix: string;
  credit_note_prefix: string;
  receipt_prefix: string;
  invoice_start_number: number;
  number_reset: "financial_year" | "never";
  payment_terms_days: number;
  default_terms: string | null;
  default_notes: string | null;
  payment_instructions: string | null;
  footer_text: string | null;
  accent_color: string;
  logo_data_url: string | null;
  round_off_to_whole: boolean;
  number_pattern: string;
  show_amount_in_words: boolean;
  late_fee_type: "none" | "fixed" | "percent";
  late_fee_value: string | null;
  late_fee_period_days: number | null;
  reminders_enabled: boolean;
  reminder_offsets: number[];
  fy_start_month: number;
  timezone: string;
  country: string;
  default_currency: string;
  /** From the country pack: the longest document number allowed (16 under India GST). */
  number_max_length: number;
}

export async function loadBillingSettings(tx: Tx, orgId: string): Promise<BillingSettings> {
  await tx.query("INSERT INTO billing_settings (organization_id) VALUES ($1) ON CONFLICT DO NOTHING", [
    orgId,
  ]);
  const { rows } = await tx.query(
    `SELECT s.invoice_prefix, s.credit_note_prefix, s.receipt_prefix, s.invoice_start_number, s.number_reset,
            s.payment_terms_days, s.default_terms, s.default_notes, s.payment_instructions, s.footer_text, s.accent_color,
            s.logo_data_url, s.round_off_to_whole, s.number_pattern, s.show_amount_in_words, s.late_fee_type,
            s.late_fee_value::text, s.late_fee_period_days, s.reminders_enabled, s.reminder_offsets, o.fy_start_month,
            o.timezone, o.country, o.default_currency
       FROM billing_settings s JOIN organizations o ON o.id = s.organization_id WHERE s.organization_id = $1`,
    [orgId],
  );
  const row = rows[0]!;
  return { ...row, number_max_length: getCountryPack(row.country).numbering.maxLength };
}

/**
 * Tenant initializer: billing settings from the country pack (number pattern, round-off to whole
 * units, amount in words). Organizations created before Phase 5 get the India defaults lazily.
 */
export async function seedBillingDefaults(tx: Tx, orgId: string): Promise<void> {
  const { rows } = await tx.query<{ country: string }>("SELECT country FROM organizations WHERE id = $1", [
    orgId,
  ]);
  const pack = getCountryPack(rows[0]!.country);
  await tx.query(
    `INSERT INTO billing_settings (organization_id, round_off_to_whole, number_pattern, show_amount_in_words)
     VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
    [orgId, pack.roundOffToWholeDefault, pack.numbering.defaultPattern, pack.invoice.amountInWords !== null],
  );
}

/** Numbering rules for nextDocumentNumber. */
export function numbering(settings: BillingSettings) {
  return { pattern: settings.number_pattern, maxLength: settings.number_max_length };
}

/** A decimal as a fixed-scale string in the currency's minor units (2 for INR, 3 for KWD, 0 for JPY). */
export function amountIn(value: Decimal | string, currency: string): string {
  return formatFixed(new Decimal(value), getCurrency(currency).minorUnits);
}

export function invalidTransition(message: string) {
  return new AppError("invalid_state_transition", message);
}

/** $1 = today in the org timezone. effective_status adds the derived "overdue". */
export const INVOICE_COLUMNS = `i.id, i.number, i.financial_year, i.status,
  CASE WHEN i.status IN ('issued','partially_paid') AND i.due_date < $1::date AND i.balance_due > 0 THEN 'overdue'
       ELSE i.status END AS effective_status,
  (i.status IN ('issued','partially_paid') AND i.due_date < $1::date AND i.balance_due > 0) AS is_overdue,
  GREATEST($1::date - i.due_date, 0) AS days_overdue,
  i.company_id, co.name AS company_name, i.contact_id, i.deal_id, d.name AS deal_name, i.quotation_id,
  q.number AS quotation_number, i.quotation_version_id, i.sales_order_id, so.number AS sales_order_number,
  i.replaces_invoice_id, ri.number AS replaces_invoice_number, i.owner_member_id, i.issue_date, i.due_date,
  i.payment_terms_days, i.customer_po_number, i.prices_include_tax, i.currency, i.exchange_rate::text AS exchange_rate, i.tax_regime,
  i.tax_treatment, i.place_of_supply_region, i.place_of_supply_country, i.sales_tax_rate_id, i.late_fee, i.reverse_charge, i.supplier, i.customer, i.document_discount_type, i.document_discount_value::text, i.round_off_enabled,
  i.subtotal::text, i.discount_total::text, i.taxable_total::text, i.tax_totals, i.tax_total::text, i.round_off::text,
  i.grand_total::text, i.amount_paid::text, i.credits_applied::text, i.balance_due::text, i.terms, i.notes, i.issued_at,
  i.voided_at, i.voided_on, i.void_reason, i.created_at, i.updated_at,
  (SELECT u.name FROM organization_members m JOIN users u ON u.id = m.user_id WHERE m.id = i.owner_member_id) AS owner_name`;
export const INVOICE_FROM = `invoices i JOIN companies co ON co.id = i.company_id LEFT JOIN deals d ON d.id = i.deal_id
  LEFT JOIN quotations q ON q.id = i.quotation_id LEFT JOIN sales_orders so ON so.id = i.sales_order_id
  LEFT JOIN invoices ri ON ri.id = i.replaces_invoice_id`;

export async function loadInvoice(tx: Tx, id: string, today: string, lock = false) {
  if (lock) await tx.query("SELECT 1 FROM invoices WHERE id = $1 FOR UPDATE", [id]);
  const { rows } = await tx.query(`SELECT ${INVOICE_COLUMNS} FROM ${INVOICE_FROM} WHERE i.id = $2`, [
    today,
    id,
  ]);
  if (!rows[0]) throw notFound("Invoice");
  return rows[0];
}

export async function loadInvoiceWithItems(tx: Tx, id: string, today: string) {
  const inv = await loadInvoice(tx, id, today);
  return { ...inv, items: await loadItems(tx, { invoice_id: id }) };
}

/**
 * Recompute an invoice's settlement from the ledger (active allocations and credit applications)
 * and store it with the resulting status. Must run in the transaction that changed the ledger,
 * after the invoice row was locked. Throws if the ledger would over-settle the invoice.
 */
export async function settleInvoice(tx: Tx, invoiceId: string) {
  const { rows } = await tx.query<{
    status: InvoiceStatus;
    currency: string;
    grand_total: string;
    paid: string[];
    credited: string[];
  }>(
    `SELECT i.status, i.currency, i.grand_total::text,
            coalesce((SELECT array_agg(a.amount::text) FROM payment_allocations a
                       WHERE a.invoice_id = i.id AND a.reversed_at IS NULL), '{}') AS paid,
            coalesce((SELECT array_agg(c.amount::text) FROM credit_applications c WHERE c.invoice_id = i.id), '{}') AS credited
       FROM invoices i WHERE i.id = $1`,
    [invoiceId],
  );
  const r = rows[0]!;
  const balance = computeBalanceDue({
    grandTotal: r.grand_total,
    allocations: r.paid,
    creditApplications: r.credited,
  });
  const sum = (xs: string[]) =>
    amountIn(
      xs.reduce((a, x) => a.plus(x), new Decimal(0)),
      r.currency,
    );
  const status = settlementStatus(r.status, r.grand_total, balance);
  const balanceDue = amountIn(balance, r.currency);
  await tx.query(
    "UPDATE invoices SET amount_paid = $2, credits_applied = $3, balance_due = $4, status = $5 WHERE id = $1",
    [invoiceId, sum(r.paid), sum(r.credited), balanceDue, status],
  );
  return { status, balance_due: balanceDue };
}

/** Lock several invoices in a fixed order (by id) so concurrent settlements cannot deadlock. */
export async function lockInvoices(tx: Tx, ids: string[]) {
  const sorted = [...new Set(ids)].sort();
  if (sorted.length)
    await tx.query("SELECT id FROM invoices WHERE id = ANY($1) ORDER BY id FOR UPDATE", [sorted]);
}

/**
 * Amount strings must be positive with no more decimals than the currency allows (two for INR,
 * three for KWD, none for JPY). Returns the normalised fixed-scale string.
 */
export function moneyIn(
  value: string,
  field: string,
  currency: string,
  opts: { allowZero?: boolean } = {},
): string {
  const minor = getCurrency(currency).minorUnits;
  const pattern = minor === 0 ? /^\d{1,16}$/ : new RegExp(`^\\d{1,16}(\\.\\d{1,${minor}})?$`);
  if (!pattern.test(value))
    throw validation(`Enter an amount in ${currency} with at most ${minor} decimals`, [
      {
        field,
        code: "invalid_amount",
        message: minor === 0 ? "Enter a whole amount such as 1500" : "Enter an amount such as 1500.00",
      },
    ]);
  const d = new Decimal(value);
  if (!opts.allowZero && d.isZero())
    throw validation("Amount must be more than zero", [
      { field, code: "non_positive_amount", message: "Enter an amount more than zero" },
    ]);
  return formatFixed(d, minor);
}

// ------------------------------------------------------------------ customer links
export const INVOICE_LINK_DAYS = 180;

export async function createInvoiceShareLink(
  tx: Tx,
  orgId: string,
  invoiceId: string,
  userId: string | null,
  now: Date,
): Promise<{ token: string; expires_at: Date }> {
  const token = newToken();
  const expires = new Date(now.getTime() + INVOICE_LINK_DAYS * 86_400_000);
  await tx.query(
    `INSERT INTO invoice_share_links (id, organization_id, invoice_id, token_hash, expires_at, created_at, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [newId(), orgId, invoiceId, hashToken(token), expires, now, userId],
  );
  return { token, expires_at: expires };
}

/** Resolve a customer invoice link (no sign-in) to its organization and invoice, or 404. */
export async function findInvoiceShare(db: Db, now: Date, token: string) {
  const found = await withoutTenant(db, async (tx) => {
    const { rows } = await tx.query<{ organization_id: string; invoice_id: string; expires_at: Date }>(
      "SELECT * FROM app_find_invoice_share($1)",
      [hashToken(token)],
    );
    return rows[0];
  });
  if (!found || found.expires_at < now) throw notFound("Invoice");
  return { orgId: found.organization_id, invoiceId: found.invoice_id };
}

export function publicInvoiceUrl(webPublicUrl: string, token: string) {
  return `${webPublicUrl.replace(/\/$/, "")}/i/${token}`;
}

// ------------------------------------------------------------------ email
export async function queueEmail(
  tx: Tx,
  orgId: string,
  m: {
    to: string[];
    cc?: string[];
    replyTo?: string | null;
    subject: string;
    body: string;
    relatedType: string;
    relatedId: string;
    userId: string | null;
  },
) {
  const id = newId();
  await tx.query(
    `INSERT INTO email_messages (id, organization_id, to_addresses, cc_addresses, reply_to, subject, body_text,
       related_type, related_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [id, orgId, m.to, m.cc ?? [], m.replyTo ?? null, m.subject, m.body, m.relatedType, m.relatedId, m.userId],
  );
  return id;
}

export async function orgDisplayName(tx: Tx): Promise<string> {
  const { rows } = await tx.query<{ display_name: string }>(
    "SELECT display_name FROM organizations WHERE id = app_current_org()",
  );
  return rows[0]!.display_name;
}

/** Best address for billing email: the invoice's contact, else the customer's primary contact. */
export async function billingEmailFor(tx: Tx, inv: { contact_id: string | null; company_id: string }) {
  const { rows } = await tx.query<{ email: string | null }>(
    `SELECT email FROM contacts WHERE archived_at IS NULL AND email IS NOT NULL
        AND (id = $1 OR (company_id = $2 AND is_primary))
      ORDER BY (id = $1) DESC NULLS LAST LIMIT 1`,
    [inv.contact_id, inv.company_id],
  );
  return rows[0]?.email ?? null;
}
