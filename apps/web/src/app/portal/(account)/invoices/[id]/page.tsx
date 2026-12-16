"use client";

import { useParams } from "next/navigation";
import { useState } from "react";
import { ApiError, apiPost } from "@/lib/api";
import { INVOICE_STATUS, methodLabel } from "@/lib/billing";
import { formatDate, formatMoney } from "@/lib/format";
import type { PortalInvoice } from "@/lib/portal";
import { Actions, Alert, Badge, Button, ButtonLink, Loading } from "@/components/ui";
import { DocumentView, salesStyles as ds } from "@/components/sales/document-view";
import { portalSessionEnded, usePortalData } from "../../portal-context";

/** One invoice: the issued document, what has been paid, download and pay online. */
export default function PortalInvoicePage() {
  const { id } = useParams<{ id: string }>();
  const { data: inv, error } = usePortalData<PortalInvoice>(`/portal/invoices/${id}`);
  const [paying, setPaying] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);

  async function pay() {
    setPaying(true);
    setPayError(null);
    try {
      // The pay page confirms the payment with the gateway; nothing is recorded from here.
      const r = await apiPost<{ url: string }>(`/portal/invoices/${id}/pay`);
      window.location.assign(r.url);
    } catch (e) {
      if (portalSessionEnded(e)) return;
      setPayError(e instanceof ApiError ? e.message : "Could not open the payment page. Try again shortly.");
      setPaying(false);
    }
  }

  if (error) return <Alert>{error}</Alert>;
  if (!inv) return <Loading />;
  const st = INVOICE_STATUS[inv.status];
  const settled = inv.status === "paid";
  return (
    <>
      <div className={ds.publicHeader}>
        <div>
          <p className="muted" style={{ margin: 0 }}>
            Invoice from {inv.organization}
          </p>
          <h1>{inv.number}</h1>
          <p className="muted" style={{ margin: "4px 0 0" }}>
            Dated {formatDate(inv.issue_date)} · due {formatDate(inv.due_date)}
          </p>
        </div>
        <Actions>
          <Badge tone={st.tone}>{st.label}</Badge>
          <ButtonLink href={`/api/v1/portal/invoices/${id}/pdf?download=1`}>Download PDF</ButtonLink>
        </Actions>
      </div>
      {settled ? (
        <Alert tone="success">This invoice is paid in full. Thank you.</Alert>
      ) : (
        <Alert tone={inv.status === "overdue" ? "error" : "info"}>
          <strong data-testid="portal-balance">
            Balance due: {formatMoney(inv.balance_due, inv.currency)}
          </strong>
          {inv.status === "overdue"
            ? ` (was due on ${formatDate(inv.due_date)})`
            : ` by ${formatDate(inv.due_date)}`}
          .
        </Alert>
      )}
      {!settled ? (
        <div className={ds.terms} style={{ marginBottom: 16 }}>
          <h3>Pay</h3>
          {payError ? <Alert>{payError}</Alert> : null}
          <Actions>
            <Button variant="primary" loading={paying} onClick={() => void pay()}>
              Pay online
            </Button>
          </Actions>
          <p className="muted" style={{ fontSize: 12, marginBottom: 0 }}>
            Opens the secure payment page for this invoice, where you can pay if {inv.organization} accepts
            online payments.
          </p>
          {inv.payment_instructions ? (
            <>
              <h3>Other ways to pay</h3>
              {inv.payment_instructions}
            </>
          ) : null}
        </div>
      ) : null}
      <DocumentView doc={inv} />
      {inv.payments.length || inv.credits.length ? (
        <div className={ds.doc} style={{ marginTop: 16 }}>
          <h3 style={{ marginTop: 0 }}>Payments and credits received</h3>
          <table className={ds.items} aria-label="Payments received">
            <tbody>
              {inv.payments.map((p, i) => (
                <tr key={`p${i}`}>
                  <td>{formatDate(p.payment_date)}</td>
                  <td>Payment by {methodLabel(p.method)}</td>
                  <td className={ds.num}>{formatMoney(p.amount, inv.currency)}</td>
                </tr>
              ))}
              {inv.credits.map((c, i) => (
                <tr key={`c${i}`}>
                  <td>{formatDate(c.applied_on)}</td>
                  <td>Credit note {c.number}</td>
                  <td className={ds.num}>{formatMoney(c.amount, inv.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </>
  );
}
