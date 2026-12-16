"use client";

import Link from "next/link";
import { methodLabel } from "@/lib/billing";
import { formatDate, formatMoney } from "@/lib/format";
import type { PortalCreditNote, PortalPayment } from "@/lib/portal";
import { Alert, EmptyState, Loading, PageHeader, Section, Table } from "@/components/ui";
import { usePortalData } from "../portal-context";
import s from "../portal.module.css";

/** Billing history: payments received (with receipts) and credit notes. */
export default function PortalPaymentsPage() {
  const payments = usePortalData<PortalPayment[]>("/portal/payments");
  const credits = usePortalData<PortalCreditNote[]>("/portal/credit-notes");
  return (
    <>
      <PageHeader
        title="Payments and receipts"
        description="Payments we have received from you, and credit notes."
      />
      {payments.error ? <Alert>{payments.error}</Alert> : null}
      <Section title="Payments">
        {!payments.data ? (
          <Loading />
        ) : payments.data.length ? (
          <Table
            label="Payments"
            head={
              <tr>
                <th>Receipt</th>
                <th>Date</th>
                <th>Method</th>
                <th>Applied to</th>
                <th className={s.num}>Amount</th>
                <th />
              </tr>
            }
          >
            {payments.data.map((p) => (
              <tr key={p.id}>
                <td>{p.number}</td>
                <td>{formatDate(p.payment_date)}</td>
                <td>
                  {methodLabel(p.method)}
                  {p.online ? " (online)" : ""}
                  {p.reference ? <span className="muted"> · {p.reference}</span> : null}
                </td>
                <td>
                  {p.applied_to.length
                    ? p.applied_to.map((a, i) => (
                        <span key={a.invoice_id}>
                          {i ? ", " : ""}
                          <Link href={`/portal/invoices/${a.invoice_id}`}>{a.invoice_number}</Link>
                        </span>
                      ))
                    : "On account"}
                </td>
                <td className={s.num}>{formatMoney(p.amount, p.currency)}</td>
                <td>
                  <a href={`/api/v1/portal/payments/${p.id}/receipt.pdf?download=1`}>Receipt</a>
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          <EmptyState
            title="No payments yet"
            body="Payments we receive from you will appear here with a receipt."
          />
        )}
      </Section>
      <Section title="Credit notes">
        {!credits.data ? (
          <Loading />
        ) : credits.data.length ? (
          <Table
            label="Credit notes"
            head={
              <tr>
                <th>Credit note</th>
                <th>Date</th>
                <th>Against invoice</th>
                <th className={s.num}>Amount</th>
                <th />
              </tr>
            }
          >
            {credits.data.map((c) => (
              <tr key={c.id}>
                <td>{c.number}</td>
                <td>{formatDate(c.issue_date)}</td>
                <td>{c.invoice_number ?? "—"}</td>
                <td className={s.num}>{formatMoney(c.grand_total, c.currency)}</td>
                <td>
                  <a href={`/api/v1/portal/credit-notes/${c.id}/pdf?download=1`}>PDF</a>
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          <EmptyState title="No credit notes" body="Credit notes issued to you will appear here." />
        )}
      </Section>
    </>
  );
}
