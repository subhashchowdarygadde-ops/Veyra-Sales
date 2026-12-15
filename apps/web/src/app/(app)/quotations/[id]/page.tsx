"use client";

import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { apiGet, apiPost } from "@/lib/api";
import type { Contact } from "@/lib/crm";
import { formatDate, formatDateTime, formatMoney, humanize } from "@/lib/format";
import {
  QUOTATION_STATUS,
  type DocEvent,
  type Quotation,
  type QuotationVersion,
  type SalesOrder,
} from "@/lib/sales";
import type { Invoice } from "@/lib/billing";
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

type Modal = null | "send" | "accept" | "reject" | "cancel" | "order";

export default function QuotationPage() {
  return (
    <Suspense fallback={<Loading />}>
      <QuotationDetail />
    </Suspense>
  );
}

const EVENT_LABEL: Record<string, string> = {
  created: "Created",
  updated: "Draft edited",
  sent: "Sent",
  revised: "Revised",
  accepted: "Accepted",
  rejected: "Rejected",
  cancelled: "Cancelled",
  converted_to_sales_order: "Sales order created",
};

function QuotationDetail() {
  const { id } = useParams<{ id: string }>();
  const params = useSearchParams();
  const router = useRouter();
  const { can } = useSession();
  const shownVersion = params.get("version");
  const q = useResource<Quotation>(`/quotations/${id}`);
  const invoices = useResource<Invoice[]>(can("invoice:read") ? `/invoices?quotation_id=${id}` : null);
  const activeInvoice = invoices.data?.find((i) => i.status !== "void");
  const history = useResource<DocEvent[]>(`/quotations/${id}/history`);
  const old = useResource<QuotationVersion>(
    shownVersion ? `/quotations/${id}/versions/${shownVersion}` : null,
  );
  const [modal, setModal] = useState<Modal>(null);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { run, busy, error, fieldErrors } = useSubmit();
  const [f, setF] = useState({
    to: "",
    cc: "",
    subject: "",
    message: "",
    name: "",
    note: "",
    reason: "",
    delivery: "",
    po: "",
  });
  const set = (k: keyof typeof f, v: string) => setF((x) => ({ ...x, [k]: v }));

  if (q.loading && !q.data) return <Loading />;
  if (q.error || !q.data) return <Alert>{q.error?.message ?? "Quotation not found"}</Alert>;
  const d = q.data;
  const doc = shownVersion && old.data ? old.data : d.current!;
  const status = QUOTATION_STATUS[d.effective_status];
  const canWrite = can("quotation:write");
  const canSend = can("quotation:send");
  const refresh = () => Promise.all([q.reload(), history.reload()]);

  async function openSend() {
    let to = "";
    if (d.contact_id) {
      const c = await apiGet<Contact>(`/contacts/${d.contact_id}`).catch(() => null);
      to = c?.email ?? "";
    }
    setF((x) => ({ ...x, to, cc: "", subject: "", message: "" }));
    setModal("send");
  }

  async function act<T>(fn: () => Promise<T>, after?: (r: T) => void) {
    const r = await run(fn);
    if (r !== undefined) {
      setModal(null);
      after?.(r);
      await refresh();
    }
  }

  const list = (v: string) =>
    v
      .split(/[,;\s]+/)
      .map((x) => x.trim())
      .filter(Boolean);

  return (
    <>
      <div className={s.crumbs}>
        <Link href="/quotations">Quotations</Link> / {d.number}
      </div>
      <PageHeader
        title={`${d.number}`}
        description={`${d.company_name} · ${formatMoney(d.grand_total, d.currency)} · version ${d.version}`}
        actions={
          <>
            <Badge tone={status.tone}>{status.label}</Badge>
            <ButtonLink
              href={`/api/v1/quotations/${d.id}/pdf?download=1${shownVersion ? `&version=${shownVersion}` : ""}`}
            >
              Download PDF
            </ButtonLink>
            {d.status === "draft" && canWrite ? (
              <ButtonLink href={`/quotations/${d.id}/edit`}>Edit</ButtonLink>
            ) : null}
            {d.status === "draft" && canSend ? (
              <Button variant="primary" onClick={() => void openSend()}>
                Send
              </Button>
            ) : null}
            {d.effective_status === "sent" && canSend ? (
              <>
                <Button onClick={() => (setF((x) => ({ ...x, reason: "", name: "" })), setModal("reject"))}>
                  Record rejection
                </Button>
                <Button
                  variant="primary"
                  onClick={() => (setF((x) => ({ ...x, name: "", note: "" })), setModal("accept"))}
                >
                  Record acceptance
                </Button>
              </>
            ) : null}
            {["sent", "rejected"].includes(d.status) && canWrite ? (
              <Button
                onClick={() =>
                  void act(
                    () => apiPost(`/quotations/${d.id}/revise`),
                    () => router.push(`/quotations/${d.id}/edit`),
                  )
                }
              >
                Revise
              </Button>
            ) : null}
            {d.status === "accepted" &&
            !d.sales_order_id &&
            invoices.data &&
            !activeInvoice &&
            can("invoice:write") ? (
              <Button
                onClick={() =>
                  void act(
                    () => apiPost<{ id: string }>(`/quotations/${d.id}/invoice`, {}),
                    (inv) => router.push(`/invoices/${inv.id}`),
                  )
                }
              >
                Create invoice
              </Button>
            ) : null}
            {d.status === "accepted" && !d.sales_order_id && !activeInvoice && can("sales_order:write") ? (
              <Button
                variant="primary"
                onClick={() => (setF((x) => ({ ...x, delivery: "", po: "" })), setModal("order"))}
              >
                Create sales order
              </Button>
            ) : null}
          </>
        }
      />
      {error && !modal ? <Alert>{error}</Alert> : null}
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      {d.effective_status === "expired" ? (
        <Alert tone="info">
          This quotation expired on {formatDate(d.valid_until)}. Revise it to send a new version with new
          dates.
        </Alert>
      ) : null}
      {d.status === "accepted" ? (
        <Alert tone="success">
          Accepted by {d.decided_by_name} on {formatDateTime(d.decided_at)}{" "}
          {d.decision_channel === "customer_link" ? "through the customer link" : "(recorded by your team)"}.
          {d.sales_order_id ? (
            <>
              {" "}
              <Link href={`/sales-orders/${d.sales_order_id}`}>View the sales order</Link>.
            </>
          ) : null}
          {activeInvoice ? (
            <>
              {" "}
              Invoiced as{" "}
              <Link href={`/invoices/${activeInvoice.id}`}>{activeInvoice.number ?? "a draft"}</Link>.
            </>
          ) : null}
        </Alert>
      ) : null}
      {d.status === "rejected" ? (
        <Alert tone="info">
          Rejected by {d.decided_by_name} on {formatDateTime(d.decided_at)}: {d.rejection_reason}
        </Alert>
      ) : null}
      {shownVersion && Number(shownVersion) !== d.version ? (
        <Alert tone="info">
          You are viewing version {shownVersion}, which is kept unchanged.{" "}
          <Link href={`/quotations/${d.id}`}>Back to the current version</Link>.
        </Alert>
      ) : null}

      <div className={s.detail}>
        <div>{doc ? <DocumentView doc={doc} /> : <Loading />}</div>
        <div>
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
                  "Deal",
                  d.deal_id ? (
                    <Link key="d" href={`/deals/${d.deal_id}`}>
                      {d.deal_name}
                    </Link>
                  ) : null,
                ],
                ["Issued", formatDate(doc?.issue_date)],
                ["Valid until", formatDate(doc?.valid_until)],
                ["Owner", d.owner_name],
                ["Sent", d.sent_at ? formatDateTime(d.sent_at) : null],
              ]}
            />
          </Panel>
          {d.has_share_link && canSend ? (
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
                  The customer can view, download and accept the quotation through the link sent to them. For
                  security the link is shown only when it is created.
                </p>
              )}
              <Button
                variant="ghost"
                onClick={() =>
                  void act(
                    () => apiPost<{ share_url: string }>(`/quotations/${d.id}/share-link`),
                    (r) => (
                      setShareUrl(r.share_url),
                      setNotice("A new customer link was created. The previous link no longer works.")
                    ),
                  )
                }
              >
                Create a new link
              </Button>
            </Panel>
          ) : null}
          <Panel title="Versions">
            <ul className={ss.timeline}>
              {d.versions?.map((v) => (
                <li key={v.version}>
                  <span>
                    <Link href={`/quotations/${d.id}?version=${v.version}`}>Version {v.version}</Link>
                    <span className={s.cellSub}>
                      {formatDate(v.issue_date)} · {v.locked_at ? "sent, locked" : "draft"}
                    </span>
                  </span>
                  <span>{formatMoney(v.grand_total, d.currency)}</span>
                </li>
              ))}
            </ul>
          </Panel>
          <Panel title="History">
            <ul className={ss.timeline} aria-label="Quotation history">
              {history.data?.map((h) => (
                <li key={h.id}>
                  <span>
                    {EVENT_LABEL[h.event] ?? humanize(h.event)}
                    {h.version ? ` · v${h.version}` : ""}
                    <span className={s.cellSub}>
                      {h.actor_type === "customer" ? `Customer: ${h.actor_name}` : (h.actor_name ?? "")}
                      {h.note ? ` · ${h.note}` : ""}
                    </span>
                  </span>
                  <span className="muted">{formatDateTime(h.occurred_at)}</span>
                </li>
              ))}
            </ul>
          </Panel>
          {["draft", "sent"].includes(d.status) && canWrite ? (
            <Button variant="ghost" onClick={() => (setF((x) => ({ ...x, reason: "" })), setModal("cancel"))}>
              Cancel quotation
            </Button>
          ) : null}
        </div>
      </div>

      <Dialog open={modal === "send"} title={`Send ${d.number}`} onClose={() => setModal(null)} wide>
        {error ? <Alert>{error}</Alert> : null}
        <p className="muted" style={{ fontSize: 13 }}>
          Sending locks this version. The email includes a link where the customer can view, download and
          accept the quotation. Emails are queued; delivery is switched on when the email service is
          configured.
        </p>
        <Field
          label="To"
          htmlFor="send-to"
          hint="Separate addresses with commas"
          error={fieldErrors["email.to"] ?? fieldErrors["email.to.0"]}
        >
          <Input id="send-to" value={f.to} onChange={(e) => set("to", e.target.value)} />
        </Field>
        <Field label="Cc" htmlFor="send-cc">
          <Input id="send-cc" value={f.cc} onChange={(e) => set("cc", e.target.value)} />
        </Field>
        <Field
          label="Subject"
          htmlFor="send-subject"
          hint={`Default: Quotation ${d.number} from your organization`}
        >
          <Input id="send-subject" value={f.subject} onChange={(e) => set("subject", e.target.value)} />
        </Field>
        <Field label="Message" htmlFor="send-message">
          <Textarea
            id="send-message"
            rows={4}
            value={f.message}
            onChange={(e) => set("message", e.target.value)}
          />
        </Field>
        <Actions>
          <Button onClick={() => setModal(null)}>Close</Button>
          <Button
            onClick={() =>
              void act(
                () => apiPost<{ share_url: string }>(`/quotations/${d.id}/send`, {}),
                (r) => (
                  setShareUrl(r.share_url),
                  setNotice("Marked as sent. Share the customer link below.")
                ),
              )
            }
            loading={busy}
          >
            Mark as sent without email
          </Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!list(f.to).length}
            onClick={() =>
              void act(
                () =>
                  apiPost<{ share_url: string }>(`/quotations/${d.id}/send`, {
                    email: {
                      to: list(f.to),
                      cc: list(f.cc),
                      subject: f.subject || undefined,
                      message: f.message || null,
                    },
                  }),
                (r) => (
                  setShareUrl(r.share_url),
                  setNotice(`Sent. The email to ${list(f.to).join(", ")} is queued.`)
                ),
              )
            }
          >
            Send by email
          </Button>
        </Actions>
      </Dialog>

      <Dialog open={modal === "accept"} title="Record acceptance" onClose={() => setModal(null)}>
        {error ? <Alert>{error}</Alert> : null}
        <Field label="Accepted by" htmlFor="acc-name" hint="The customer's name, as they confirmed">
          <Input id="acc-name" value={f.name} onChange={(e) => set("name", e.target.value)} />
        </Field>
        <Field label="Note" htmlFor="acc-note" hint="For example: confirmed by phone, PO to follow">
          <Textarea id="acc-note" value={f.note} onChange={(e) => set("note", e.target.value)} />
        </Field>
        <Actions>
          <Button onClick={() => setModal(null)}>Close</Button>
          <Button
            variant="primary"
            loading={busy}
            onClick={() =>
              void act(() =>
                apiPost(`/quotations/${d.id}/accept`, { accepted_by_name: f.name, note: f.note || null }),
              )
            }
          >
            Record acceptance
          </Button>
        </Actions>
      </Dialog>

      <Dialog open={modal === "reject"} title="Record rejection" onClose={() => setModal(null)}>
        {error ? <Alert>{error}</Alert> : null}
        <Field label="Reason" htmlFor="rej-reason" error={fieldErrors.reason}>
          <Textarea id="rej-reason" value={f.reason} onChange={(e) => set("reason", e.target.value)} />
        </Field>
        <Field label="Rejected by" htmlFor="rej-name">
          <Input id="rej-name" value={f.name} onChange={(e) => set("name", e.target.value)} />
        </Field>
        <Actions>
          <Button onClick={() => setModal(null)}>Close</Button>
          <Button
            variant="danger"
            loading={busy}
            disabled={!f.reason.trim()}
            onClick={() =>
              void act(() =>
                apiPost(`/quotations/${d.id}/reject`, { reason: f.reason, rejected_by_name: f.name || null }),
              )
            }
          >
            Record rejection
          </Button>
        </Actions>
      </Dialog>

      <Dialog open={modal === "cancel"} title="Cancel quotation" onClose={() => setModal(null)}>
        {error ? <Alert>{error}</Alert> : null}
        <Field label="Reason" htmlFor="cancel-reason">
          <Textarea id="cancel-reason" value={f.reason} onChange={(e) => set("reason", e.target.value)} />
        </Field>
        <Actions>
          <Button onClick={() => setModal(null)}>Close</Button>
          <Button
            variant="danger"
            loading={busy}
            disabled={!f.reason.trim()}
            onClick={() => void act(() => apiPost(`/quotations/${d.id}/cancel`, { reason: f.reason }))}
          >
            Cancel quotation
          </Button>
        </Actions>
      </Dialog>

      <Dialog open={modal === "order"} title="Create sales order" onClose={() => setModal(null)}>
        {error ? <Alert>{error}</Alert> : null}
        <p className="muted" style={{ fontSize: 13 }}>
          The order copies the accepted version ({formatMoney(d.grand_total, d.currency)}) exactly.
        </p>
        <Field
          label="Expected delivery or service date"
          htmlFor="so-delivery"
          error={fieldErrors.expected_delivery_date}
        >
          <Input
            id="so-delivery"
            type="date"
            value={f.delivery}
            onChange={(e) => set("delivery", e.target.value)}
          />
        </Field>
        <Field label="Customer PO number" htmlFor="so-po">
          <Input id="so-po" value={f.po} onChange={(e) => set("po", e.target.value)} />
        </Field>
        <Actions>
          <Button onClick={() => setModal(null)}>Close</Button>
          <Button
            variant="primary"
            loading={busy}
            onClick={() =>
              void act(
                () =>
                  apiPost<SalesOrder>(`/quotations/${d.id}/sales-order`, {
                    expected_delivery_date: f.delivery || null,
                    customer_po_number: f.po || null,
                  }),
                (so) => router.push(`/sales-orders/${so.id}`),
              )
            }
          >
            Create sales order
          </Button>
        </Actions>
      </Dialog>
    </>
  );
}
