"use client";

import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { ApiError, apiGet, apiPost } from "@/lib/api";
import type { AttemptStatus, PayOptions } from "@/lib/online";
import { INVOICE_STATUS, methodLabel, type InvoiceEffectiveStatus, type PaymentMethod } from "@/lib/billing";
import { formatDate, formatMoney, setFormatLocale } from "@/lib/format";
import type { DocTotals } from "@/lib/sales";
import { Actions, Alert, Badge, Button, ButtonLink, Loading } from "@/components/ui";
import { DocumentView, salesStyles as s } from "@/components/sales/document-view";

interface PublicInvoice extends DocTotals {
  organization: string;
  number: string;
  status: InvoiceEffectiveStatus;
  issue_date: string;
  due_date: string;
  reverse_charge: boolean;
  amount_paid: string;
  credits_applied: string;
  balance_due: string;
  payment_instructions: string | null;
  payments: { payment_date: string; method: PaymentMethod; amount: string }[];
  credits: { number: string; applied_on: string; amount: string }[];
}

/** The customer's view of an issued invoice, reached through the emailed link. No sign-in. */
export default function PublicInvoicePage() {
  const { token } = useParams<{ token: string }>();
  const [inv, setInv] = useState<PublicInvoice | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pay, setPay] = useState<PayOptions | null>(null);
  const [paying, setPaying] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);
  /** After coming back from the gateway: what the gateway (not this browser) says happened. */
  const [returned, setReturned] = useState<{ status: AttemptStatus | "checking" | "cancelled" } | null>(null);
  const [reloads, setReloads] = useState(0);

  useEffect(() => {
    apiGet<PayOptions>(`/public/invoices/${token}/pay`)
      .then(setPay)
      .catch(() => setPay(null));
  }, [token, reloads]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("payment_cancelled")) {
      setReturned({ status: "cancelled" });
      return;
    }
    const attempt = params.get("payment");
    if (!attempt || !/^[0-9a-f-]{36}$/.test(attempt)) return;
    setReturned({ status: "checking" });
    let tries = 0;
    let stopped = false;
    // The gateway's webhook can arrive a moment after the browser: ask a few times, then leave it.
    const check = () =>
      apiGet<{ status: AttemptStatus }>(`/public/invoices/${token}/pay/${attempt}`)
        .then((r) => {
          if (stopped) return;
          setReturned({ status: r.status });
          if (r.status === "succeeded" || r.status === "processing") setReloads((n) => n + 1);
          else if (r.status === "open" && ++tries < 5) setTimeout(check, 2000);
        })
        .catch(() => !stopped && setReturned({ status: "open" }));
    void check();
    return () => {
      stopped = true;
    };
  }, [token]);

  async function startPayment() {
    setPaying(true);
    setPayError(null);
    try {
      const r = await apiPost<{ checkout_url: string }>(`/public/invoices/${token}/pay`);
      window.location.assign(r.checkout_url);
    } catch (e) {
      setPayError(e instanceof ApiError ? e.message : "Could not start the payment. Try again shortly.");
      setPaying(false);
    }
  }

  useEffect(() => {
    apiGet<PublicInvoice>(`/public/invoices/${token}`)
      .then((d) => {
        // Amounts and dates follow the seller's locale, as on the PDF.
        setFormatLocale(d.supplier.locale ?? "en");
        setInv(d);
      })
      .catch((e) =>
        setLoadError(
          e instanceof ApiError && e.status === 404
            ? "This link is not valid or has expired. Ask the sender for a new link."
            : "Could not load the invoice. Try again shortly.",
        ),
      );
  }, [token, reloads]);

  if (loadError)
    return (
      <main className={s.publicWrap}>
        <Alert>{loadError}</Alert>
      </main>
    );
  if (!inv)
    return (
      <main className={s.publicWrap}>
        <Loading />
      </main>
    );
  const st = INVOICE_STATUS[inv.status];
  const settled = inv.status === "paid";
  return (
    <main className={s.publicWrap}>
      <div className={s.publicHeader}>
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
          <ButtonLink href={`/api/v1/public/invoices/${token}/pdf?download=1`}>Download PDF</ButtonLink>
        </Actions>
      </div>
      {returned?.status === "checking" ? (
        <Alert tone="info">Checking your payment with the payment provider…</Alert>
      ) : null}
      {returned?.status === "succeeded" ? (
        <Alert tone="success">
          Payment received. Thank you. A receipt has been recorded on this invoice.
        </Alert>
      ) : null}
      {returned?.status === "processing" || (!returned && pay?.processing) ? (
        <Alert tone="info">
          Your payment is being confirmed by your bank. This page will show it as paid once it clears.
        </Alert>
      ) : null}
      {returned?.status === "open" ? (
        <Alert tone="info">
          We have not received a confirmed payment yet. If you completed the payment, it will appear here
          shortly; otherwise you can try again.
        </Alert>
      ) : null}
      {returned?.status === "failed" ? (
        <Alert>The payment did not go through. You can try again.</Alert>
      ) : null}
      {returned?.status === "cancelled" ? (
        <Alert tone="info">Payment cancelled. Nothing was charged.</Alert>
      ) : null}
      {settled ? (
        <Alert tone="success">This invoice is paid in full. Thank you.</Alert>
      ) : (
        <Alert tone={inv.status === "overdue" ? "error" : "info"}>
          <strong data-testid="public-balance">
            Balance due: {formatMoney(inv.balance_due, inv.currency)}
          </strong>
          {inv.status === "overdue"
            ? ` (was due on ${formatDate(inv.due_date)})`
            : ` by ${formatDate(inv.due_date)}`}
          .
        </Alert>
      )}
      {!settled && pay?.available ? (
        <div className={s.terms} style={{ marginBottom: 16 }}>
          <h3>Pay online</h3>
          {payError ? <Alert>{payError}</Alert> : null}
          <Actions>
            <Button variant="primary" disabled={paying} onClick={() => void startPayment()}>
              {paying ? "Opening secure checkout…" : `Pay ${formatMoney(pay.amount, pay.currency)} now`}
            </Button>
          </Actions>
          <p className="muted" style={{ fontSize: 12, marginBottom: 0 }}>
            You will pay on {pay.provider_label}&apos;s secure page. Card details are not shared with{" "}
            {inv.organization}.{pay.test_mode ? " Test mode: no real money is charged." : ""}
          </p>
        </div>
      ) : null}
      {!settled && inv.payment_instructions ? (
        <div className={s.terms} style={{ marginBottom: 16 }}>
          <h3>How to pay</h3>
          {inv.payment_instructions}
        </div>
      ) : null}
      <DocumentView doc={inv} />
      {inv.reverse_charge ? (
        <p className="muted" style={{ fontSize: 13 }}>
          Tax on this supply is payable by the recipient under reverse charge.
        </p>
      ) : null}
      {inv.payments.length || inv.credits.length ? (
        <div className={s.doc} style={{ marginTop: 16 }}>
          <h3 style={{ marginTop: 0 }}>Payments and credits received</h3>
          <table className={s.items} aria-label="Payments received">
            <tbody>
              {inv.payments.map((p, i) => (
                <tr key={`p${i}`}>
                  <td>{formatDate(p.payment_date)}</td>
                  <td>Payment by {methodLabel(p.method)}</td>
                  <td className={s.num}>{formatMoney(p.amount, inv.currency)}</td>
                </tr>
              ))}
              {inv.credits.map((c, i) => (
                <tr key={`c${i}`}>
                  <td>{formatDate(c.applied_on)}</td>
                  <td>Credit note {c.number}</td>
                  <td className={s.num}>{formatMoney(c.amount, inv.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <p className="muted" style={{ fontSize: 12, marginTop: 24, textAlign: "center" }}>
        Shared securely by {inv.organization} using VEYRA Sales.
      </p>
    </main>
  );
}
