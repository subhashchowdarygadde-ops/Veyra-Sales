"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { apiDelete, apiGet, apiPost } from "@/lib/api";
import { methodLabel, type InvoiceDetail } from "@/lib/billing";
import type { Contact } from "@/lib/crm";
import { formatDate, formatDateTime, formatMoney, humanize } from "@/lib/format";
import type { DocEvent } from "@/lib/sales";
import { useSession } from "@/lib/session";
import { useResource } from "@/lib/use-resource";
import { useSubmit } from "@/lib/use-submit";
import {
  Actions,
  Alert,
  Button,
  ButtonLink,
  Dialog,
  Field,
  Input,
  KeyValue,
  Loading,
  PageHeader,
  Panel,
  Textarea,
} from "@/components/ui";
import { crmStyles as s } from "@/components/crm/common";
import { DocumentView, salesStyles as ss } from "@/components/sales/document-view";
import { InvoiceOnlinePayments } from "@/components/billing/online";
import {
  CreditNoteDialog,
  EmailFields,
  InvoiceStatusBadge,
  RecordPaymentDialog,
  splitEmails,
} from "@/components/billing/billing";

type Modal = null | "issue" | "send" | "remind" | "void" | "payment" | "credit" | "delete";

const EVENT_LABEL: Record<string, string> = {
  created: "Created",
  updated: "Draft edited",
  issued: "Issued",
  sent: "Emailed",
  reminder_sent: "Reminder sent",
  credit_note_issued: "Credit note issued",
  payment_reversed: "Payment reversed",
  voided: "Voided",
};

export default function InvoicePage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { can } = useSession();
  const inv = useResource<InvoiceDetail>(`/invoices/${id}`);
  const history = useResource<DocEvent[]>(`/invoices/${id}/history`);
  const [modal, setModal] = useState<Modal>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [mail, setMail] = useState({ to: "", cc: "", subject: "", message: "" });
  const [issueDate, setIssueDate] = useState("");
  const [emailOnIssue, setEmailOnIssue] = useState(true);
  const [reason, setReason] = useState("");
  const { run, busy, error, fieldErrors } = useSubmit();

  if (inv.loading && !inv.data) return <Loading />;
  if (inv.error || !inv.data) return <Alert>{inv.error?.message ?? "Invoice not found"}</Alert>;
  const d = inv.data;
  const isOpen = d.status === "issued" || d.status === "partially_paid";
  const title = d.number ?? "Draft invoice";
  const refresh = () => Promise.all([inv.reload(), history.reload()]);

  async function contactEmail() {
    if (!d.contact_id) return "";
    const c = await apiGet<Contact>(`/contacts/${d.contact_id}`).catch(() => null);
    return c?.email ?? "";
  }
  async function openMail(m: "issue" | "send" | "remind") {
    setMail({ to: await contactEmail(), cc: "", subject: "", message: "" });
    // Empty means the organization's today: the browser's date can be a day ahead or behind it.
    setIssueDate("");
    setEmailOnIssue(true);
    setModal(m);
  }

  async function act<T>(fn: () => Promise<T>, after?: (r: T) => void) {
    const r = await run(fn);
    if (r !== undefined) {
      setModal(null);
      after?.(r);
      await refresh();
    }
  }
  const emailBody = () => ({
    to: splitEmails(mail.to),
    cc: splitEmails(mail.cc),
    subject: mail.subject.trim() || undefined,
    message: mail.message.trim() || null,
  });

  return (
    <>
      <div className={s.crumbs}>
        <Link href="/invoices">Invoices</Link> / {title}
      </div>
      <PageHeader
        title={title}
        description={`${d.company_name} · ${formatMoney(d.grand_total, d.currency)}${
          d.status !== "draft" && d.status !== "void"
            ? ` · balance ${formatMoney(d.balance_due, d.currency)}`
            : ""
        }`}
        actions={
          <>
            <InvoiceStatusBadge status={d.effective_status} />
            <ButtonLink href={`/api/v1/invoices/${d.id}/pdf?download=1`}>
              {d.status === "draft" ? "Preview PDF" : "Download PDF"}
            </ButtonLink>
            {d.status === "draft" && can("invoice:write") ? (
              <ButtonLink href={`/invoices/${d.id}/edit`}>Edit</ButtonLink>
            ) : null}
            {d.status === "draft" && can("invoice:issue") ? (
              <Button variant="primary" onClick={() => void openMail("issue")}>
                Issue invoice
              </Button>
            ) : null}
            {d.status !== "draft" && d.status !== "void" && can("invoice:issue") ? (
              <Button onClick={() => void openMail("send")}>Email</Button>
            ) : null}
            {isOpen && can("invoice:issue") ? (
              <Button onClick={() => void openMail("remind")}>Send reminder</Button>
            ) : null}
            {d.status !== "draft" && d.status !== "void" && can("credit_note:write") ? (
              <Button onClick={() => setModal("credit")}>Credit note</Button>
            ) : null}
            {isOpen && can("payment:record") ? (
              <Button variant="primary" onClick={() => setModal("payment")}>
                Record payment
              </Button>
            ) : null}
            {d.status === "void" && can("invoice:write") ? (
              <Button
                variant="primary"
                onClick={() =>
                  void act(
                    () => apiPost<{ id: string }>(`/invoices/${d.id}/duplicate`),
                    (r) => router.push(`/invoices/${r.id}/edit`),
                  )
                }
              >
                Create replacement
              </Button>
            ) : null}
          </>
        }
      />
      {error && !modal ? <Alert>{error}</Alert> : null}
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      {d.status === "draft" ? (
        <Alert tone="info">
          This is a draft. Totals are final once it is issued; the number is given at that point and the
          invoice can no longer be edited.
        </Alert>
      ) : null}
      {d.is_overdue ? (
        <Alert>
          Overdue by {d.days_overdue} days. {formatMoney(d.balance_due, d.currency)} was due on{" "}
          {formatDate(d.due_date)}.
        </Alert>
      ) : null}
      {d.status === "void" ? (
        <Alert tone="info">
          Voided on {formatDate(d.voided_on)}: {d.void_reason}. The number {d.number} stays used and is not
          reissued.
          {d.replaced_by.length ? (
            <>
              {" "}
              Replaced by{" "}
              {d.replaced_by.map((r) => (
                <Link key={r.id} href={`/invoices/${r.id}`}>
                  {r.number ?? "a draft"}
                </Link>
              ))}
              .
            </>
          ) : null}
        </Alert>
      ) : null}
      {d.replaces_invoice_id ? (
        <Alert tone="info">
          Replaces the voided invoice{" "}
          <Link href={`/invoices/${d.replaces_invoice_id}`}>{d.replaces_invoice_number}</Link>.
        </Alert>
      ) : null}

      <div className={s.detail}>
        <div>
          <DocumentView doc={d} />
        </div>
        <div>
          <Panel title="Balance">
            <div className={ss.totals} style={{ margin: 0, width: "100%" }} aria-label="Balance">
              <div>
                <span>Invoice total</span>
                <span>{formatMoney(d.grand_total, d.currency)}</span>
              </div>
              <div>
                <span>Payments received</span>
                <span>-{formatMoney(d.amount_paid, d.currency)}</span>
              </div>
              <div>
                <span>Credit notes applied</span>
                <span>-{formatMoney(d.credits_applied, d.currency)}</span>
              </div>
              <div className={ss.grand}>
                <span>Balance due</span>
                <span data-testid="balance-due">
                  {d.status === "void" ? "—" : formatMoney(d.balance_due, d.currency)}
                </span>
              </div>
            </div>
          </Panel>
          <Panel title="Details">
            <KeyValue
              items={[
                [
                  "Customer",
                  <Link key="c" href={`/companies/${d.company_id}`}>
                    {d.company_name}
                  </Link>,
                ],
                [
                  "Source",
                  d.sales_order_id ? (
                    <Link key="so" href={`/sales-orders/${d.sales_order_id}`}>
                      {d.sales_order_number}
                    </Link>
                  ) : d.quotation_id ? (
                    <Link key="q" href={`/quotations/${d.quotation_id}`}>
                      {d.quotation_number}
                    </Link>
                  ) : (
                    "Entered directly"
                  ),
                ],
                ["Invoice date", formatDate(d.issue_date)],
                ["Due date", `${formatDate(d.due_date)} (${d.payment_terms_days} days)`],
                ["Customer PO", d.customer_po_number],
                ["Owner", d.owner_name],
                ["Issued", d.issued_at ? formatDateTime(d.issued_at) : null],
              ]}
            />
          </Panel>
          {d.payments_visible && d.status !== "draft" ? (
            <Panel title="Payments">
              {d.payments.length ? (
                <ul className={ss.timeline} aria-label="Payments">
                  {d.payments.map((p) => (
                    <li key={p.id}>
                      <span>
                        <Link href={`/payments/${p.payment_id}`}>{p.payment_number}</Link>
                        <span className={s.cellSub}>
                          {formatDate(p.payment_date)} · {methodLabel(p.method)}
                          {p.reference ? ` · ${p.reference}` : ""}
                          {p.reversed_at ? " · reversed" : ""}
                        </span>
                      </span>
                      <span style={p.reversed_at ? { textDecoration: "line-through" } : undefined}>
                        {formatMoney(p.amount, d.currency)}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                  No payments yet.
                </p>
              )}
            </Panel>
          ) : null}
          {d.credit_notes.length ? (
            <Panel title="Credit notes">
              <ul className={ss.timeline} aria-label="Credit notes">
                {d.credit_notes.map((c) => (
                  <li key={c.id}>
                    <span>
                      <Link href={`/credit-notes/${c.id}`}>{c.number ?? "Draft credit note"}</Link>
                      <span className={s.cellSub}>
                        {formatDate(c.issue_date)} · {humanize(c.reason)} · {humanize(c.status)}
                      </span>
                    </span>
                    <span>{formatMoney(c.grand_total, d.currency)}</span>
                  </li>
                ))}
              </ul>
            </Panel>
          ) : null}
          {d.status !== "draft" && d.status !== "void" && can("invoice:issue") ? (
            <Panel title="Customer link">
              {shareUrl ? (
                <div className={ss.shareBox}>
                  <Input
                    readOnly
                    value={shareUrl}
                    aria-label="Customer link URL"
                    onFocus={(e) => e.currentTarget.select()}
                  />
                  <Button
                    onClick={() =>
                      void navigator.clipboard?.writeText(shareUrl).then(() => setNotice("Link copied."))
                    }
                  >
                    Copy
                  </Button>
                </div>
              ) : (
                <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
                  The customer can view and download the invoice and see payments received, without signing
                  in. Links are shown only when created and last 180 days.
                </p>
              )}
              <Actions>
                <Button
                  variant="ghost"
                  onClick={() =>
                    void act(
                      () => apiPost<{ share_url: string }>(`/invoices/${d.id}/share-link`, {}),
                      (r) => (setShareUrl(r.share_url), setNotice("Customer link created.")),
                    )
                  }
                >
                  Create link
                </Button>
                <Button
                  variant="ghost"
                  onClick={() =>
                    void act(
                      () =>
                        apiPost<{ share_url: string }>(`/invoices/${d.id}/share-link`, {
                          revoke_existing: true,
                        }),
                      (r) => (
                        setShareUrl(r.share_url),
                        setNotice("A new link was created and all earlier links stopped working.")
                      ),
                    )
                  }
                >
                  Revoke old links
                </Button>
              </Actions>
            </Panel>
          ) : null}
          {can("payment:read") && d.status !== "draft" ? (
            <InvoiceOnlinePayments
              invoiceId={d.id}
              payable={["issued", "partially_paid"].includes(d.status)}
              canRecord={can("payment:record")}
            />
          ) : null}
          {d.reminders.length ? (
            <Panel title="Reminders">
              <ul className={ss.timeline} aria-label="Reminders">
                {d.reminders.map((r) => (
                  <li key={r.id}>
                    <span>
                      {r.kind === "manual"
                        ? "Sent by your team"
                        : r.offset_days !== null && r.offset_days < 0
                          ? `${-r.offset_days} days before due`
                          : `${r.offset_days} days after due`}
                      <span className={s.cellSub}>
                        {(r.to_addresses ?? []).join(", ")}
                        {r.email_status ? ` · ${humanize(r.email_status)}` : ""}
                      </span>
                    </span>
                    <span className="muted">{formatDateTime(r.sent_at)}</span>
                  </li>
                ))}
              </ul>
            </Panel>
          ) : null}
          <Panel title="History">
            <ul className={ss.timeline} aria-label="Invoice history">
              {history.data?.map((h) => (
                <li key={h.id}>
                  <span>
                    {EVENT_LABEL[h.event] ?? humanize(h.event)}
                    <span className={s.cellSub}>
                      {h.actor_type === "customer" ? "Customer" : (h.actor_name ?? "System")}
                      {h.note ? ` · ${h.note}` : ""}
                    </span>
                  </span>
                  <span className="muted">{formatDateTime(h.occurred_at)}</span>
                </li>
              ))}
            </ul>
          </Panel>
          <Actions>
            {d.status === "draft" && can("invoice:write") ? (
              <Button variant="ghost" onClick={() => setModal("delete")}>
                Delete draft
              </Button>
            ) : null}
            {d.status !== "draft" && d.status !== "void" && can("invoice:write") ? (
              <Button
                variant="ghost"
                onClick={() =>
                  void act(
                    () => apiPost<{ id: string }>(`/invoices/${d.id}/duplicate`),
                    (r) => router.push(`/invoices/${r.id}/edit`),
                  )
                }
              >
                Duplicate
              </Button>
            ) : null}
            {isOpen && can("invoice:void") ? (
              <Button variant="ghost" onClick={() => (setReason(""), setModal("void"))}>
                Void invoice
              </Button>
            ) : null}
          </Actions>
        </div>
      </div>

      <Dialog open={modal === "issue"} title="Issue invoice" onClose={() => setModal(null)} wide>
        {error ? <Alert>{error}</Alert> : null}
        <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
          Issuing gives the next number in the financial year and locks the invoice. Corrections after this
          are made with a credit note.
        </p>
        <Field
          label="Invoice date"
          htmlFor="issue-date"
          hint="Empty: today. Cannot be in the future or before your latest issued invoice"
          error={fieldErrors.issue_date}
        >
          <Input
            id="issue-date"
            type="date"
            value={issueDate}
            onChange={(e) => setIssueDate(e.target.value)}
          />
        </Field>
        <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 14, margin: "8px 0" }}>
          <input type="checkbox" checked={emailOnIssue} onChange={(e) => setEmailOnIssue(e.target.checked)} />
          Email the invoice to the customer
        </label>
        {emailOnIssue ? (
          <EmailFields
            value={mail}
            onChange={setMail}
            subjectHint="Default: Invoice <number> from your organization"
          />
        ) : null}
        <Actions>
          <Button onClick={() => setModal(null)}>Close</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={emailOnIssue && !splitEmails(mail.to).length}
            onClick={() =>
              void act(
                () =>
                  apiPost<{ invoice: InvoiceDetail; share_url?: string }>(`/invoices/${d.id}/issue`, {
                    issue_date: issueDate || undefined,
                    email: emailOnIssue ? emailBody() : null,
                  }),
                (r) => {
                  if (r.share_url) setShareUrl(r.share_url);
                  setNotice(
                    `Issued as ${r.invoice.number}.${emailOnIssue ? ` The email to ${splitEmails(mail.to).join(", ")} is queued.` : ""}`,
                  );
                },
              )
            }
          >
            Issue invoice
          </Button>
        </Actions>
      </Dialog>

      <Dialog open={modal === "send"} title={`Email ${title}`} onClose={() => setModal(null)} wide>
        {error ? <Alert>{error}</Alert> : null}
        <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
          The email includes the PDF and a link where the customer can view the invoice and payments received.
        </p>
        <EmailFields
          value={mail}
          onChange={setMail}
          subjectHint={`Default: Invoice ${title} from your organization`}
        />
        <Actions>
          <Button onClick={() => setModal(null)}>Close</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!splitEmails(mail.to).length}
            onClick={() =>
              void act(
                () => apiPost<{ share_url: string }>(`/invoices/${d.id}/send`, emailBody()),
                (r) => (
                  setShareUrl(r.share_url),
                  setNotice(`Email to ${splitEmails(mail.to).join(", ")} queued.`)
                ),
              )
            }
          >
            Send email
          </Button>
        </Actions>
      </Dialog>

      <Dialog open={modal === "remind"} title="Send payment reminder" onClose={() => setModal(null)} wide>
        {error ? <Alert>{error}</Alert> : null}
        <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
          Reminds the customer of the balance of {formatMoney(d.balance_due, d.currency)}, due{" "}
          {formatDate(d.due_date)}. Leave the address empty to use the invoice&apos;s billing contact.
        </p>
        <EmailFields value={mail} onChange={setMail} showSubject={false} />
        <Actions>
          <Button onClick={() => setModal(null)}>Close</Button>
          <Button
            variant="primary"
            loading={busy}
            onClick={() =>
              void act(
                () =>
                  apiPost(`/invoices/${d.id}/remind`, {
                    ...(splitEmails(mail.to).length ? { to: splitEmails(mail.to) } : {}),
                    message: mail.message.trim() || null,
                  }),
                () => setNotice("Reminder queued."),
              )
            }
          >
            Send reminder
          </Button>
        </Actions>
      </Dialog>

      <Dialog open={modal === "void"} title={`Void ${title}`} onClose={() => setModal(null)}>
        {error ? <Alert>{error}</Alert> : null}
        <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
          Voiding cancels the invoice in full. It is allowed only before any payment or credit is recorded
          against it; otherwise raise a credit note. The number stays used.
        </p>
        <Field label="Reason" htmlFor="void-reason" error={fieldErrors.reason}>
          <Textarea id="void-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <Actions>
          <Button onClick={() => setModal(null)}>Close</Button>
          <Button
            variant="danger"
            loading={busy}
            disabled={!reason.trim()}
            onClick={() =>
              void act(
                () => apiPost(`/invoices/${d.id}/void`, { reason }),
                () => setNotice("Invoice voided."),
              )
            }
          >
            Void invoice
          </Button>
        </Actions>
      </Dialog>

      <Dialog open={modal === "delete"} title="Delete draft" onClose={() => setModal(null)}>
        {error ? <Alert>{error}</Alert> : null}
        <p style={{ fontSize: 14 }}>Delete this draft invoice? It was never issued, so no number is lost.</p>
        <Actions>
          <Button onClick={() => setModal(null)}>Close</Button>
          <Button
            variant="danger"
            loading={busy}
            onClick={() =>
              void run(() => apiDelete(`/invoices/${d.id}`).then(() => true)).then(
                (ok) => ok && router.push("/invoices"),
              )
            }
          >
            Delete draft
          </Button>
        </Actions>
      </Dialog>

      <RecordPaymentDialog
        open={modal === "payment"}
        onClose={() => setModal(null)}
        company={{ id: d.company_id, label: d.company_name }}
        invoiceId={d.id}
        onDone={(p) => {
          setModal(null);
          setNotice(`Payment ${p.number} of ${formatMoney(p.amount, p.currency)} recorded.`);
          void refresh();
        }}
      />
      <CreditNoteDialog
        open={modal === "credit"}
        onClose={() => setModal(null)}
        invoice={{ id: d.id, number: d.number }}
        onDone={(cn) => router.push(`/credit-notes/${cn.id}`)}
      />
    </>
  );
}
