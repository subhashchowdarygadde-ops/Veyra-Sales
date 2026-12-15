"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { apiGet, apiPost, apiPostOnce, newIdempotencyKey } from "@/lib/api";
import {
  CREDIT_REASONS,
  INVOICE_STATUS,
  fromMinor,
  moneyPattern,
  paymentMethodsFor,
  todayIso,
  toMinor,
  type CreditNoteDetail,
  type CreditReason,
  type CreditableLine,
  type Invoice,
  type InvoiceEffectiveStatus,
  type PaymentDetail,
  type PaymentMethod,
} from "@/lib/billing";
import { formatDate, formatMoney } from "@/lib/format";
import { useSession } from "@/lib/session";
import { useSubmit } from "@/lib/use-submit";
import { CurrencySelect } from "@/components/geo/fields";
import { Actions, Alert, Badge, Button, Dialog, Field, Input, Select, Textarea } from "@/components/ui";
import { RecordPicker, crmStyles as s } from "@/components/crm/common";
import ss from "@/components/sales/sales.module.css";

export function InvoiceStatusBadge({ status }: { status: InvoiceEffectiveStatus }) {
  const st = INVOICE_STATUS[status];
  return <Badge tone={st.tone}>{st.label}</Badge>;
}

/** Money cell aligned for tables. */
export function Amount({ value, currency }: { value: string | null | undefined; currency: string }) {
  return (
    <span style={{ fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
      {formatMoney(value, currency)}
    </span>
  );
}

export const numCell = { textAlign: "right" as const, fontVariantNumeric: "tabular-nums" as const };

/**
 * Record a payment received (bank transfer, UPI, cheque, cash…) and allocate it to the customer's
 * open invoices. Any amount not allocated stays as customer credit. The request carries an
 * Idempotency-Key created when the dialog opens, so a double submit records one payment.
 * Totals are checked by the API; the remaining-to-allocate figure here is exact paise arithmetic.
 */
export function RecordPaymentDialog({
  open,
  onClose,
  onDone,
  company: fixedCompany,
  invoiceId,
}: {
  open: boolean;
  onClose: () => void;
  onDone: (p: PaymentDetail) => void;
  company?: { id: string; label: string } | null;
  invoiceId?: string;
}) {
  const { org, pack } = useSession();
  const [company, setCompany] = useState<{ id: string; label: string } | null>(fixedCompany ?? null);
  const [allOpen, setOpenInvoices] = useState<Invoice[]>([]);
  // A payment is in one currency and settles invoices in that currency only.
  const [currency, setCurrency] = useState("");
  const cur = currency || org?.default_currency || "INR";
  const money = moneyPattern(cur);
  const openInvoices = allOpen.filter((i) => i.currency === cur);
  const [f, setF] = useState({
    payment_date: todayIso(),
    amount: "",
    method: "bank_transfer" as PaymentMethod,
    reference: "",
    notes: "",
  });
  const [alloc, setAlloc] = useState<Record<string, string>>({});
  const [key, setKey] = useState(newIdempotencyKey);
  const { run, busy, error, fieldErrors } = useSubmit();

  useEffect(() => {
    if (!open) return;
    setKey(newIdempotencyKey());
    setCompany(fixedCompany ?? null);
    setF({ payment_date: todayIso(), amount: "", method: "bank_transfer", reference: "", notes: "" });
    setAlloc({});
    setCurrency("");
  }, [open]);

  const companyId = company?.id ?? null;
  useEffect(() => {
    if (!open || !companyId) return setOpenInvoices([]);
    // Keyed on the company id, not the object, and stale answers dropped: a second load landing
    // after the user typed would otherwise put the prefilled amount back over their input.
    let current = true;
    void apiGet<Invoice[]>(`/invoices?company_id=${companyId}&status=open&limit=100`)
      .then((rows) => {
        if (!current) return;
        const sorted = [...rows].sort((a, b) =>
          a.due_date === b.due_date
            ? a.issue_date.localeCompare(b.issue_date)
            : a.due_date.localeCompare(b.due_date),
        );
        setOpenInvoices(sorted);
        const target = invoiceId ? sorted.find((i) => i.id === invoiceId) : undefined;
        const currencies = [...new Set(sorted.map((i) => i.currency))];
        setCurrency(target?.currency ?? (currencies.length === 1 ? currencies[0]! : ""));
        if (target) {
          setF((x) => ({ ...x, amount: target.balance_due }));
          setAlloc({ [target.id]: target.balance_due });
        }
      })
      .catch(() => current && setOpenInvoices([]));
    return () => {
      current = false;
    };
  }, [open, companyId, invoiceId]);

  const amountOk = money.test(f.amount.trim());
  const allocated = useMemo(
    () =>
      Object.values(alloc)
        .filter((v) => money.test(v.trim()))
        .reduce((a, v) => a + toMinor(v, cur), 0n),
    [alloc],
  );
  const remaining = amountOk ? toMinor(f.amount, cur) - allocated : null;

  /** Fill allocations oldest due date first, up to the amount received. */
  function autoAllocate() {
    if (!amountOk) return;
    let left = toMinor(f.amount, cur);
    const next: Record<string, string> = {};
    for (const inv of openInvoices) {
      if (left <= 0n) break;
      const bal = toMinor(inv.balance_due, cur);
      const take = bal < left ? bal : left;
      next[inv.id] = fromMinor(take, cur);
      left -= take;
    }
    setAlloc(next);
  }

  async function save() {
    if (!company) return;
    const allocations = Object.entries(alloc)
      .filter(([, v]) => money.test(v.trim()) && toMinor(v, cur) > 0n)
      .map(([invoice_id, amount]) => ({ invoice_id, amount: amount.trim() }));
    const p = await run(() =>
      apiPostOnce<PaymentDetail>(
        "/payments",
        {
          company_id: company.id,
          payment_date: f.payment_date || undefined,
          amount: f.amount.trim(),
          currency: cur,
          method: f.method,
          reference: f.reference.trim() || null,
          notes: f.notes.trim() || null,
          allocations,
        },
        key,
      ),
    );
    if (p) onDone(p);
  }

  return (
    <Dialog open={open} title="Record payment" onClose={onClose} wide>
      {error ? <Alert>{error}</Alert> : null}
      <div className={ss.builderGrid}>
        <Field label="Customer" htmlFor="pay-company" error={fieldErrors.company_id}>
          {fixedCompany ? (
            <Input id="pay-company" value={fixedCompany.label} readOnly />
          ) : (
            <RecordPicker
              id="pay-company"
              endpoint="/companies"
              value={company}
              onChange={(c) => {
                setCompany(c);
                setAlloc({});
              }}
              labelOf={(r) => String(r.name)}
              placeholder="Search customers"
            />
          )}
        </Field>
        <Field label="Currency" htmlFor="pay-currency" error={fieldErrors.currency}>
          <CurrencySelect
            id="pay-currency"
            value={cur}
            onChange={(v) => {
              setCurrency(v);
              setAlloc({});
            }}
          />
        </Field>
        <Field label={`Amount received (${cur})`} htmlFor="pay-amount" error={fieldErrors.amount}>
          <Input
            id="pay-amount"
            inputMode="decimal"
            value={f.amount}
            onChange={(e) => setF({ ...f, amount: e.target.value })}
            invalid={Boolean(fieldErrors.amount)}
          />
        </Field>
        <Field label="Payment date" htmlFor="pay-date" error={fieldErrors.payment_date}>
          <Input
            id="pay-date"
            type="date"
            value={f.payment_date}
            onChange={(e) => setF({ ...f, payment_date: e.target.value })}
          />
        </Field>
        <Field label="Method" htmlFor="pay-method">
          <Select
            id="pay-method"
            value={f.method}
            onChange={(e) => setF({ ...f, method: e.target.value as PaymentMethod })}
          >
            {paymentMethodsFor(pack).map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label="Reference"
          htmlFor="pay-ref"
          hint="UTR, UPI reference or cheque number"
          error={fieldErrors.reference}
        >
          <Input
            id="pay-ref"
            value={f.reference}
            onChange={(e) => setF({ ...f, reference: e.target.value })}
          />
        </Field>
      </div>
      {company ? (
        <>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              margin: "8px 0",
            }}
          >
            <strong style={{ fontSize: 14 }}>Apply to open invoices</strong>
            <Button
              type="button"
              variant="ghost"
              onClick={autoAllocate}
              disabled={!amountOk || !openInvoices.length}
            >
              Apply oldest first
            </Button>
          </div>
          {openInvoices.length ? (
            <table className={ss.items} aria-label="Open invoices">
              <thead>
                <tr>
                  <th>Invoice</th>
                  <th>Due</th>
                  <th className={ss.num}>Balance</th>
                  <th className={ss.num} style={{ width: 150 }}>
                    Apply ({cur})
                  </th>
                </tr>
              </thead>
              <tbody>
                {openInvoices.map((inv, i) => (
                  <tr key={inv.id}>
                    <td>
                      {inv.number}
                      {inv.is_overdue ? (
                        <span className={s.cellSub} style={{ color: "var(--danger, #b42318)" }}>
                          {inv.days_overdue} days overdue
                        </span>
                      ) : null}
                    </td>
                    <td>{formatDate(inv.due_date)}</td>
                    <td className={ss.num}>{formatMoney(inv.balance_due, cur)}</td>
                    <td>
                      <Input
                        aria-label={`Apply to ${inv.number}`}
                        inputMode="decimal"
                        value={alloc[inv.id] ?? ""}
                        placeholder="0.00"
                        onChange={(e) => setAlloc({ ...alloc, [inv.id]: e.target.value })}
                        invalid={Boolean(fieldErrors[`allocations.${i}.amount`])}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="muted" style={{ fontSize: 13 }}>
              This customer has no open invoices. The payment will be kept as customer credit.
            </p>
          )}
          {remaining !== null ? (
            <p style={{ fontSize: 13, marginTop: 8 }} data-testid="payment-remaining">
              {remaining < 0n ? (
                <span style={{ color: "var(--danger, #b42318)" }}>
                  Allocations are {formatMoney(fromMinor(-remaining, cur), cur)} more than the amount
                  received.
                </span>
              ) : remaining > 0n ? (
                <>{formatMoney(fromMinor(remaining, cur), cur)} will be kept as customer credit.</>
              ) : (
                <>The whole amount is allocated.</>
              )}
            </p>
          ) : null}
        </>
      ) : null}
      <Field label="Notes" htmlFor="pay-notes">
        <Textarea
          id="pay-notes"
          rows={2}
          value={f.notes}
          onChange={(e) => setF({ ...f, notes: e.target.value })}
        />
      </Field>
      <Actions>
        <Button onClick={onClose}>Close</Button>
        <Button
          variant="primary"
          loading={busy}
          disabled={!company || !amountOk || (remaining !== null && remaining < 0n)}
          onClick={() => void save()}
        >
          Record payment
        </Button>
      </Actions>
    </Dialog>
  );
}

/**
 * Raise a credit note against an issued invoice, by taxable amount per line (tax follows at the
 * invoice's rates) or for everything still creditable. Saved as a draft for review, then issued.
 */
export function CreditNoteDialog({
  open,
  onClose,
  onDone,
  invoice,
}: {
  open: boolean;
  onClose: () => void;
  onDone: (cn: CreditNoteDetail) => void;
  invoice: { id: string; number: string | null };
}) {
  const [lines, setLines] = useState<CreditableLine[]>([]);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [reason, setReason] = useState<CreditReason>("discount");
  const [note, setNote] = useState("");
  const [date, setDate] = useState(todayIso());
  const { run, busy, error, fieldErrors } = useSubmit();

  useEffect(() => {
    if (!open) return;
    setAmounts({});
    setNote("");
    setReason("discount");
    setDate(todayIso());
    void apiGet<CreditableLine[]>(`/invoices/${invoice.id}/creditable`)
      .then(setLines)
      .catch(() => setLines([]));
  }, [open, invoice.id]);

  const cur = lines[0]?.currency ?? "INR";
  const money = moneyPattern(cur);
  const chosen = Object.entries(amounts).filter(([, v]) => money.test(v.trim()) && toMinor(v, cur) > 0n);

  async function save(all: boolean) {
    const cn = await run(() =>
      apiPost<CreditNoteDetail>(`/invoices/${invoice.id}/credit-notes`, {
        issue_date: date || undefined,
        reason,
        reason_note: note.trim() || null,
        ...(all
          ? {}
          : {
              lines: chosen.map(([invoice_item_id, amount]) => ({ invoice_item_id, amount: amount.trim() })),
            }),
      }),
    );
    if (cn) onDone(cn);
  }

  return (
    <Dialog open={open} title={`Credit note against ${invoice.number ?? "invoice"}`} onClose={onClose} wide>
      {error ? <Alert>{error}</Alert> : null}
      <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
        Enter the taxable value to credit on each line. Tax is reversed at the invoice&apos;s rates. The
        credit note is saved as a draft so you can check it before issuing.
      </p>
      <div className={ss.builderGrid}>
        <Field label="Reason" htmlFor="cn-reason" error={fieldErrors.reason}>
          <Select id="cn-reason" value={reason} onChange={(e) => setReason(e.target.value as CreditReason)}>
            {CREDIT_REASONS.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Credit note date" htmlFor="cn-date" error={fieldErrors.issue_date}>
          <Input id="cn-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
      </div>
      <table className={ss.items} aria-label="Creditable lines">
        <thead>
          <tr>
            <th>#</th>
            <th>Item</th>
            <th className={ss.num}>Taxable</th>
            <th className={ss.num}>Already credited</th>
            <th className={ss.num}>Can credit</th>
            <th className={ss.num} style={{ width: 150 }}>
              Credit ({cur}, before tax)
            </th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={l.invoice_item_id}>
              <td>{l.position}</td>
              <td>{l.name}</td>
              <td className={ss.num}>{formatMoney(l.taxable, cur)}</td>
              <td className={ss.num}>{formatMoney(l.credited, cur)}</td>
              <td className={ss.num}>{formatMoney(l.creditable, cur)}</td>
              <td>
                <Input
                  aria-label={`Credit line ${l.position}`}
                  inputMode="decimal"
                  placeholder="0.00"
                  value={amounts[l.invoice_item_id] ?? ""}
                  disabled={toMinor(l.creditable, cur) === 0n}
                  onChange={(e) => setAmounts({ ...amounts, [l.invoice_item_id]: e.target.value })}
                  invalid={Boolean(fieldErrors[`lines.${i}.amount`])}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <Field label="Note" htmlFor="cn-note" hint="Shown on the credit note">
        <Textarea id="cn-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      <Actions>
        <Button onClick={onClose}>Close</Button>
        <Button loading={busy} onClick={() => void save(true)}>
          Credit everything remaining
        </Button>
        <Button variant="primary" loading={busy} disabled={!chosen.length} onClick={() => void save(false)}>
          Create draft credit note
        </Button>
      </Actions>
    </Dialog>
  );
}

/** Email recipients, subject and message, shared by issue, send and reminder dialogs. */
export function EmailFields({
  value,
  onChange,
  subjectHint,
  showSubject = true,
}: {
  value: { to: string; cc: string; subject: string; message: string };
  onChange: (v: { to: string; cc: string; subject: string; message: string }) => void;
  subjectHint?: string;
  showSubject?: boolean;
}) {
  return (
    <>
      <Field label="To" htmlFor="mail-to" hint="Separate addresses with commas">
        <Input id="mail-to" value={value.to} onChange={(e) => onChange({ ...value, to: e.target.value })} />
      </Field>
      {showSubject ? (
        <>
          <Field label="Cc" htmlFor="mail-cc">
            <Input
              id="mail-cc"
              value={value.cc}
              onChange={(e) => onChange({ ...value, cc: e.target.value })}
            />
          </Field>
          <Field label="Subject" htmlFor="mail-subject" hint={subjectHint}>
            <Input
              id="mail-subject"
              value={value.subject}
              onChange={(e) => onChange({ ...value, subject: e.target.value })}
            />
          </Field>
        </>
      ) : null}
      <Field label="Message" htmlFor="mail-message">
        <Textarea
          id="mail-message"
          rows={4}
          value={value.message}
          onChange={(e) => onChange({ ...value, message: e.target.value })}
        />
      </Field>
    </>
  );
}

export const splitEmails = (v: string) =>
  v
    .split(/[,;\s]+/)
    .map((x) => x.trim())
    .filter(Boolean);

export function InvoiceLink({ id, number }: { id: string; number: string | null }) {
  return <Link href={`/invoices/${id}`}>{number ?? "Draft invoice"}</Link>;
}

/**
 * Apply an unallocated payment or a credit note's remaining credit to the customer's open
 * invoices. `path` is /payments/:id/allocations or /credit-notes/:id/apply.
 */
export function AllocateDialog({
  open,
  onClose,
  onDone,
  path,
  companyId,
  available,
  currency: cur,
  title,
}: {
  open: boolean;
  onClose: () => void;
  onDone: () => void;
  path: string;
  companyId: string;
  available: string;
  /** Credit can only settle invoices in its own currency. */
  currency: string;
  title: string;
}) {
  const money = moneyPattern(cur);
  const [allInvoices, setInvoices] = useState<Invoice[]>([]);
  const invoices = allInvoices.filter((i) => i.currency === cur);
  const [alloc, setAlloc] = useState<Record<string, string>>({});
  const { run, busy, error } = useSubmit();
  useEffect(() => {
    if (!open) return;
    setAlloc({});
    void apiGet<Invoice[]>(`/invoices?company_id=${companyId}&status=open&limit=100`)
      .then((rows) => setInvoices([...rows].sort((a, b) => a.due_date.localeCompare(b.due_date))))
      .catch(() => setInvoices([]));
  }, [open, companyId]);
  const chosen = Object.entries(alloc).filter(([, v]) => money.test(v.trim()) && toMinor(v, cur) > 0n);
  const left = toMinor(available, cur) - chosen.reduce((a, [, v]) => a + toMinor(v, cur), 0n);
  return (
    <Dialog open={open} title={title} onClose={onClose} wide>
      {error ? <Alert>{error}</Alert> : null}
      <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
        Available to apply: {formatMoney(available, cur)}.
      </p>
      {invoices.length ? (
        <table className={ss.items} aria-label="Open invoices">
          <thead>
            <tr>
              <th>Invoice</th>
              <th>Due</th>
              <th className={ss.num}>Balance</th>
              <th className={ss.num} style={{ width: 150 }}>
                Apply ({cur})
              </th>
            </tr>
          </thead>
          <tbody>
            {invoices.map((inv) => (
              <tr key={inv.id}>
                <td>{inv.number}</td>
                <td>{formatDate(inv.due_date)}</td>
                <td className={ss.num}>{formatMoney(inv.balance_due, cur)}</td>
                <td>
                  <Input
                    aria-label={`Apply to ${inv.number}`}
                    inputMode="decimal"
                    placeholder="0.00"
                    value={alloc[inv.id] ?? ""}
                    onChange={(e) => setAlloc({ ...alloc, [inv.id]: e.target.value })}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted" style={{ fontSize: 13 }}>
          This customer has no open invoices.
        </p>
      )}
      {left < 0n ? (
        <Alert>That is {formatMoney(fromMinor(-left, cur), cur)} more than is available.</Alert>
      ) : null}
      <Actions>
        <Button onClick={onClose}>Close</Button>
        <Button
          variant="primary"
          loading={busy}
          disabled={!chosen.length || left < 0n}
          onClick={() =>
            void run(() =>
              apiPost(path, {
                allocations: chosen.map(([invoice_id, amount]) => ({ invoice_id, amount: amount.trim() })),
              }),
            ).then((r) => r !== undefined && onDone())
          }
        >
          Apply
        </Button>
      </Actions>
    </Dialog>
  );
}

/** Refund money back to the customer from a payment's or credit note's unused balance. */
export function RefundDialog({
  open,
  onClose,
  onDone,
  path,
  available,
  currency: cur,
}: {
  open: boolean;
  onClose: () => void;
  onDone: () => void;
  path: string;
  available: string;
  currency: string;
}) {
  const { pack } = useSession();
  const money = moneyPattern(cur);
  const [f, setF] = useState({
    amount: "",
    refund_date: todayIso(),
    method: "bank_transfer" as PaymentMethod,
    reference: "",
    reason: "",
  });
  const [key, setKey] = useState(newIdempotencyKey);
  const { run, busy, error, fieldErrors } = useSubmit();
  useEffect(() => {
    if (!open) return;
    setKey(newIdempotencyKey());
    setF({ amount: available, refund_date: todayIso(), method: "bank_transfer", reference: "", reason: "" });
  }, [open, available]);
  return (
    <Dialog open={open} title="Record refund" onClose={onClose}>
      {error ? <Alert>{error}</Alert> : null}
      <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
        Record money you have already paid back to the customer. Up to {formatMoney(available, cur)} can be
        refunded. No money is moved by VEYRA Sales.
      </p>
      <Field label={`Amount (${cur})`} htmlFor="ref-amount" error={fieldErrors.amount}>
        <Input
          id="ref-amount"
          inputMode="decimal"
          value={f.amount}
          onChange={(e) => setF({ ...f, amount: e.target.value })}
        />
      </Field>
      <Field label="Refund date" htmlFor="ref-date" error={fieldErrors.refund_date}>
        <Input
          id="ref-date"
          type="date"
          value={f.refund_date}
          onChange={(e) => setF({ ...f, refund_date: e.target.value })}
        />
      </Field>
      <Field label="Method" htmlFor="ref-method">
        <Select
          id="ref-method"
          value={f.method}
          onChange={(e) => setF({ ...f, method: e.target.value as PaymentMethod })}
        >
          {paymentMethodsFor(pack).map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Reference" htmlFor="ref-ref">
        <Input id="ref-ref" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} />
      </Field>
      <Field label="Reason" htmlFor="ref-reason" error={fieldErrors.reason}>
        <Textarea id="ref-reason" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} />
      </Field>
      <Actions>
        <Button onClick={onClose}>Close</Button>
        <Button
          variant="primary"
          loading={busy}
          disabled={!money.test(f.amount.trim()) || !f.reason.trim()}
          onClick={() =>
            void run(() =>
              apiPostOnce(
                path,
                {
                  amount: f.amount.trim(),
                  refund_date: f.refund_date || undefined,
                  method: f.method,
                  reference: f.reference.trim() || null,
                  reason: f.reason.trim(),
                },
                key,
              ),
            ).then((r) => r !== undefined && onDone())
          }
        >
          Record refund
        </Button>
      </Actions>
    </Dialog>
  );
}

/** A reason prompt for irreversible actions (reverse a payment, void a credit note). */
export function ReasonDialog({
  open,
  title,
  body,
  confirm,
  onClose,
  onConfirm,
  busy,
  error,
}: {
  open: boolean;
  title: string;
  body: string;
  confirm: string;
  onClose: () => void;
  onConfirm: (reason: string) => void;
  busy: boolean;
  error: string | null;
}) {
  const [reason, setReason] = useState("");
  useEffect(() => {
    if (open) setReason("");
  }, [open]);
  return (
    <Dialog open={open} title={title} onClose={onClose}>
      {error ? <Alert>{error}</Alert> : null}
      <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
        {body}
      </p>
      <Field label="Reason" htmlFor="reason-text">
        <Textarea id="reason-text" value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
      <Actions>
        <Button onClick={onClose}>Close</Button>
        <Button
          variant="danger"
          loading={busy}
          disabled={!reason.trim()}
          onClick={() => onConfirm(reason.trim())}
        >
          {confirm}
        </Button>
      </Actions>
    </Dialog>
  );
}
