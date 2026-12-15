"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { apiPost } from "@/lib/api";
import { isZero, methodLabel, type PaymentDetail } from "@/lib/billing";
import { formatDate, formatDateTime, formatMoney, humanize } from "@/lib/format";
import { useSession } from "@/lib/session";
import { useResource } from "@/lib/use-resource";
import { useSubmit } from "@/lib/use-submit";
import { Alert, Badge, Button, KeyValue, Loading, PageHeader, Panel, Table } from "@/components/ui";
import { crmStyles as s } from "@/components/crm/common";
import { salesStyles as ss } from "@/components/sales/document-view";
import { AllocateDialog, ReasonDialog, RefundDialog, numCell } from "@/components/billing/billing";
import { GatewayRefundDialog } from "@/components/billing/online";

export default function PaymentPage() {
  const { id } = useParams<{ id: string }>();
  const { can } = useSession();
  const pay = useResource<PaymentDetail>(`/payments/${id}`);
  const [modal, setModal] = useState<null | "allocate" | "reverse" | "refund" | "gateway-refund">(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { run, busy, error } = useSubmit();

  if (pay.loading && !pay.data) return <Loading />;
  if (pay.error || !pay.data) return <Alert>{pay.error?.message ?? "Payment not found"}</Alert>;
  const p = pay.data;
  const live = p.status === "completed";
  const done = (msg: string) => {
    setModal(null);
    setNotice(msg);
    void pay.reload();
  };

  return (
    <>
      <div className={s.crumbs}>
        <Link href="/payments">Payments</Link> / {p.number}
      </div>
      <PageHeader
        title={p.number}
        description={`${p.company_name} · ${formatMoney(p.amount, p.currency)} by ${methodLabel(p.method)}`}
        actions={
          <>
            <Badge tone={live ? "success" : "danger"}>{live ? "Completed" : "Reversed"}</Badge>
            {live && !isZero(p.unallocated) && can("payment:record") ? (
              <Button variant="primary" onClick={() => setModal("allocate")}>
                Apply to invoices
              </Button>
            ) : null}
            {live && !isZero(p.unallocated) && can("payment:reverse") && p.gateway_id ? (
              <Button onClick={() => setModal("gateway-refund")}>Refund to customer</Button>
            ) : null}
            {live && !isZero(p.unallocated) && can("payment:reverse") && !p.gateway_id ? (
              <Button onClick={() => setModal("refund")}>Record refund</Button>
            ) : null}
            {live && can("payment:reverse") ? (
              <Button variant="ghost" onClick={() => setModal("reverse")}>
                Reverse payment
              </Button>
            ) : null}
          </>
        }
      />
      {error && !modal ? <Alert>{error}</Alert> : null}
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      {!live ? (
        <Alert tone="info">
          Reversed on {formatDate(p.reversed_on)}: {p.reversal_reason}. Its allocations were removed and the
          invoices reopened.
        </Alert>
      ) : null}
      <div className={s.detail}>
        <div>
          <Panel title="Applied to invoices">
            {p.allocations.length ? (
              <Table
                label="Allocations"
                head={
                  <tr>
                    <th>Invoice</th>
                    <th>Invoice date</th>
                    <th>Applied on</th>
                    <th style={{ textAlign: "right" }}>Invoice total</th>
                    <th style={{ textAlign: "right" }}>Amount applied</th>
                  </tr>
                }
              >
                {p.allocations.map((a) => (
                  <tr key={a.id}>
                    <td>
                      <Link href={`/invoices/${a.invoice_id}`}>{a.invoice_number}</Link>
                      {a.reversed_at ? <span className={s.cellSub}>reversed</span> : null}
                    </td>
                    <td>{formatDate(a.issue_date)}</td>
                    <td>{formatDate(a.allocated_on)}</td>
                    <td style={numCell}>{formatMoney(a.grand_total, p.currency)}</td>
                    <td style={numCell}>{formatMoney(a.amount, p.currency)}</td>
                  </tr>
                ))}
              </Table>
            ) : (
              <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                Not applied to any invoice yet.
              </p>
            )}
          </Panel>
          {p.refunds.length ? (
            <Panel title="Refunds">
              <ul className={ss.timeline} aria-label="Refunds">
                {p.refunds.map((r) => (
                  <li key={r.id}>
                    <span>
                      {formatDate(r.refund_date)} · {methodLabel(r.method)}
                      <span className={s.cellSub}>
                        {r.reason}
                        {r.reference ? ` · ${r.reference}` : ""}
                      </span>
                    </span>
                    <span>{formatMoney(r.amount, p.currency)}</span>
                  </li>
                ))}
              </ul>
            </Panel>
          ) : null}
        </div>
        <div>
          <Panel title="Payment">
            <KeyValue
              items={[
                [
                  "Customer",
                  <Link key="c" href={`/companies/${p.company_id}`}>
                    {p.company_name}
                  </Link>,
                ],
                ["Date received", formatDate(p.payment_date)],
                [
                  "Method",
                  p.gateway_provider
                    ? `${methodLabel(p.method)} (${p.gateway_provider === "razorpay" ? "Razorpay" : "Stripe"})`
                    : methodLabel(p.method),
                ],
                ["Reference", p.reference],
                ["Amount", formatMoney(p.amount, p.currency)],
                ["Applied", formatMoney(p.amount_allocated, p.currency)],
                ["Refunded", formatMoney(p.amount_refunded, p.currency)],
                ["Unused credit", formatMoney(p.unallocated, p.currency)],
                ["Recorded by", p.recorded_by],
                ["Notes", p.notes],
              ]}
            />
          </Panel>
          <Panel title="History">
            <ul className={ss.timeline} aria-label="Payment history">
              {p.history.map((h) => (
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
        </div>
      </div>
      <AllocateDialog
        open={modal === "allocate"}
        onClose={() => setModal(null)}
        onDone={() => done("Payment applied.")}
        path={`/payments/${p.id}/allocations`}
        companyId={p.company_id}
        available={p.unallocated}
        currency={p.currency}
        title={`Apply ${p.number} to invoices`}
      />
      <RefundDialog
        open={modal === "refund"}
        onClose={() => setModal(null)}
        onDone={() => done("Refund recorded.")}
        path={`/payments/${p.id}/refunds`}
        available={p.unallocated}
        currency={p.currency}
      />
      {p.gateway_id ? (
        <GatewayRefundDialog
          open={modal === "gateway-refund"}
          onClose={() => setModal(null)}
          onDone={(status) =>
            done(
              status === "pending" ? "Refund sent; the gateway is still processing it." : "Refund completed.",
            )
          }
          paymentId={p.id}
          available={p.unallocated}
          currency={p.currency}
          providerLabel={p.gateway_provider === "razorpay" ? "Razorpay" : "Stripe"}
        />
      ) : null}
      <ReasonDialog
        open={modal === "reverse"}
        title={`Reverse ${p.number}`}
        body="Use this when a cheque bounces or a payment was recorded by mistake. The allocations are removed and the invoices become unpaid again. The receipt number stays used."
        confirm="Reverse payment"
        busy={busy}
        error={error}
        onClose={() => setModal(null)}
        onConfirm={(reason) =>
          void run(() => apiPost(`/payments/${p.id}/reverse`, { reason })).then(
            (r) => r !== undefined && done("Payment reversed."),
          )
        }
      />
    </>
  );
}
