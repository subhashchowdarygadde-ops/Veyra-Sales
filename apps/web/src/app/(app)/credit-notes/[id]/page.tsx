"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { apiDelete, apiPost } from "@/lib/api";
import {
  CREDIT_NOTE_STATUS,
  CREDIT_REASONS,
  isZero,
  methodLabel,
  type CreditNoteDetail,
} from "@/lib/billing";
import { formatDate, formatDateTime, formatMoney, humanize } from "@/lib/format";
import { useSession } from "@/lib/session";
import { useResource } from "@/lib/use-resource";
import { useSubmit } from "@/lib/use-submit";
import {
  Actions,
  Alert,
  Badge,
  Button,
  ButtonLink,
  Dialog,
  KeyValue,
  Loading,
  PageHeader,
  Panel,
} from "@/components/ui";
import { crmStyles as s } from "@/components/crm/common";
import { DocumentView, salesStyles as ss } from "@/components/sales/document-view";
import { AllocateDialog, ReasonDialog, RefundDialog } from "@/components/billing/billing";

export default function CreditNotePage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { can } = useSession();
  const cn = useResource<CreditNoteDetail>(`/credit-notes/${id}`);
  const [modal, setModal] = useState<null | "issue" | "apply" | "refund" | "void">(null);
  const [applyToInvoice, setApplyToInvoice] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const { run, busy, error } = useSubmit();

  if (cn.loading && !cn.data) return <Loading />;
  if (cn.error || !cn.data) return <Alert>{cn.error?.message ?? "Credit note not found"}</Alert>;
  const c = cn.data;
  const title = c.number ?? "Draft credit note";
  const canWrite = can("credit_note:write");
  const done = (msg: string) => {
    setModal(null);
    setNotice(msg);
    void cn.reload();
  };
  // DocumentView renders any tax document; a credit note has no discount column or terms.
  const doc = {
    ...c,
    subtotal: c.taxable_total,
    discount_total: "0",
    prices_include_tax: false,
    sales_tax_rate_id: null,
    terms: null,
    notes: c.reason_note,
  };

  return (
    <>
      <div className={s.crumbs}>
        <Link href="/credit-notes">Credit notes</Link> / {title}
      </div>
      <PageHeader
        title={title}
        description={`${c.company_name} · against ${c.invoice_number} · ${formatMoney(c.grand_total, c.currency)}`}
        actions={
          <>
            <Badge tone={CREDIT_NOTE_STATUS[c.status].tone}>{CREDIT_NOTE_STATUS[c.status].label}</Badge>
            <ButtonLink href={`/api/v1/credit-notes/${c.id}/pdf?download=1`}>
              {c.status === "draft" ? "Preview PDF" : "Download PDF"}
            </ButtonLink>
            {c.status === "draft" && canWrite ? (
              <Button variant="primary" onClick={() => (setApplyToInvoice(true), setModal("issue"))}>
                Issue credit note
              </Button>
            ) : null}
            {c.status === "issued" && !isZero(c.remaining) && canWrite ? (
              <Button variant="primary" onClick={() => setModal("apply")}>
                Apply to invoices
              </Button>
            ) : null}
            {c.status === "issued" && !isZero(c.remaining) && can("payment:reverse") ? (
              <Button onClick={() => setModal("refund")}>Record refund</Button>
            ) : null}
          </>
        }
      />
      {error && !modal ? <Alert>{error}</Alert> : null}
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      {c.status === "draft" ? (
        <Alert tone="info">
          Draft. Check the lines, then issue it. Issuing gives the next credit note number and, by default,
          reduces the balance of {c.invoice_number}.
        </Alert>
      ) : null}
      {c.status === "void" ? <Alert tone="info">Voided: {c.void_reason}</Alert> : null}
      <div className={s.detail}>
        <div>
          <DocumentView doc={doc} />
        </div>
        <div>
          <Panel title="Credit note">
            <KeyValue
              items={[
                [
                  "Customer",
                  <Link key="c" href={`/companies/${c.company_id}`}>
                    {c.company_name}
                  </Link>,
                ],
                [
                  "Original invoice",
                  <Link key="i" href={`/invoices/${c.invoice_id}`}>
                    {`${c.invoice_number} of ${formatDate(c.invoice_date)}`}
                  </Link>,
                ],
                ["Reason", CREDIT_REASONS.find((r) => r.value === c.reason)?.label],
                ["Date", formatDate(c.issue_date)],
                ["Total credit", formatMoney(c.grand_total, c.currency)],
                ["Applied to invoices", formatMoney(c.amount_applied, c.currency)],
                ["Refunded", formatMoney(c.amount_refunded, c.currency)],
                ["Unused", formatMoney(c.remaining, c.currency)],
              ]}
            />
          </Panel>
          {c.applications.length ? (
            <Panel title="Applied to">
              <ul className={ss.timeline} aria-label="Applications">
                {c.applications.map((a) => (
                  <li key={a.id}>
                    <span>
                      <Link href={`/invoices/${a.invoice_id}`}>{a.invoice_number}</Link>
                      <span className={s.cellSub}>{formatDate(a.applied_on)}</span>
                    </span>
                    <span>{formatMoney(a.amount, c.currency)}</span>
                  </li>
                ))}
              </ul>
            </Panel>
          ) : null}
          {c.refunds.length ? (
            <Panel title="Refunds">
              <ul className={ss.timeline} aria-label="Refunds">
                {c.refunds.map((r) => (
                  <li key={r.id}>
                    <span>
                      {formatDate(r.refund_date)} · {methodLabel(r.method)}
                      <span className={s.cellSub}>{r.reason}</span>
                    </span>
                    <span>{formatMoney(r.amount, c.currency)}</span>
                  </li>
                ))}
              </ul>
            </Panel>
          ) : null}
          <Panel title="History">
            <ul className={ss.timeline} aria-label="Credit note history">
              {c.history.map((h) => (
                <li key={h.id}>
                  <span>
                    {humanize(h.event)}
                    <span className={s.cellSub}>
                      {h.actor_name ?? ""}
                      {h.note ? ` · ${h.note}` : ""}
                    </span>
                  </span>
                  <span className="muted">{formatDateTime(h.occurred_at)}</span>
                </li>
              ))}
            </ul>
          </Panel>
          <Actions>
            {c.status === "draft" && canWrite ? (
              <Button
                variant="ghost"
                onClick={() =>
                  void run(() => apiDelete(`/credit-notes/${c.id}`).then(() => true)).then(
                    (ok) => ok && router.push(`/invoices/${c.invoice_id}`),
                  )
                }
              >
                Delete draft
              </Button>
            ) : null}
            {c.status === "issued" && isZero(c.amount_applied) && isZero(c.amount_refunded) && canWrite ? (
              <Button variant="ghost" onClick={() => setModal("void")}>
                Void credit note
              </Button>
            ) : null}
          </Actions>
        </div>
      </div>

      <Dialog open={modal === "issue"} title="Issue credit note" onClose={() => setModal(null)}>
        {error ? <Alert>{error}</Alert> : null}
        <p style={{ fontSize: 14 }}>
          Issue a credit note for {formatMoney(c.grand_total, c.currency)} against {c.invoice_number}?
        </p>
        <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 14 }}>
          <input
            type="checkbox"
            checked={applyToInvoice}
            onChange={(e) => setApplyToInvoice(e.target.checked)}
          />
          Reduce the balance of {c.invoice_number} (anything above its balance stays as customer credit)
        </label>
        <Actions>
          <Button onClick={() => setModal(null)}>Close</Button>
          <Button
            variant="primary"
            loading={busy}
            onClick={() =>
              void run(() =>
                apiPost<CreditNoteDetail>(`/credit-notes/${c.id}/issue`, {
                  apply_to_invoice: applyToInvoice,
                }),
              ).then((r) => r && done(`Issued as ${r.number}.`))
            }
          >
            Issue credit note
          </Button>
        </Actions>
      </Dialog>
      <AllocateDialog
        open={modal === "apply"}
        onClose={() => setModal(null)}
        onDone={() => done("Credit applied.")}
        path={`/credit-notes/${c.id}/apply`}
        companyId={c.company_id}
        available={c.remaining}
        currency={c.currency}
        title={`Apply ${title}`}
      />
      <RefundDialog
        open={modal === "refund"}
        onClose={() => setModal(null)}
        onDone={() => done("Refund recorded.")}
        path={`/credit-notes/${c.id}/refunds`}
        available={c.remaining}
        currency={c.currency}
      />
      <ReasonDialog
        open={modal === "void"}
        title={`Void ${title}`}
        body="Voiding cancels this credit note. It is allowed only while none of it has been applied or refunded. The number stays used."
        confirm="Void credit note"
        busy={busy}
        error={error}
        onClose={() => setModal(null)}
        onConfirm={(reason) =>
          void run(() => apiPost(`/credit-notes/${c.id}/void`, { reason })).then(
            (r) => r !== undefined && done("Credit note voided."),
          )
        }
      />
    </>
  );
}
