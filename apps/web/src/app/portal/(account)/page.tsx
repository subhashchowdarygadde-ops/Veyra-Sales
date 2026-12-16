"use client";

import Link from "next/link";
import { INVOICE_STATUS } from "@/lib/billing";
import { formatDate, formatMoney } from "@/lib/format";
import type { PortalInvoiceRow, PortalOverview } from "@/lib/portal";
import { Alert, Badge, EmptyState, Loading, PageHeader, Section, Table } from "@/components/ui";
import { usePortalData, usePortalMe } from "./portal-context";
import s from "./portal.module.css";

/** Portal home: what is owed, what is overdue, and quotations waiting for an answer. */
export default function PortalOverviewPage() {
  const { me } = usePortalMe();
  const overview = usePortalData<PortalOverview>("/portal/overview");
  const open = usePortalData<PortalInvoiceRow[]>("/portal/invoices?status=open");
  if (overview.error) return <Alert>{overview.error}</Alert>;
  if (!overview.data || !open.data) return <Loading />;
  const o = overview.data;
  return (
    <>
      <PageHeader title={`Hello, ${me.first_name}`} description={`Your account with ${me.organization}.`} />
      <div className={s.tiles}>
        {o.balances.length ? (
          o.balances.map((b) => (
            <div className={s.tile} key={b.currency}>
              <p>Outstanding ({b.currency})</p>
              <strong data-testid={`outstanding-${b.currency}`}>
                {formatMoney(b.outstanding, b.currency)}
              </strong>
              <p>
                {b.open_invoices} open invoice{b.open_invoices === 1 ? "" : "s"}
                {b.overdue_invoices
                  ? `, ${b.overdue_invoices} overdue (${formatMoney(b.overdue, b.currency)})`
                  : ""}
              </p>
            </div>
          ))
        ) : (
          <div className={s.tile}>
            <p>Outstanding</p>
            <strong>Nothing to pay</strong>
          </div>
        )}
        <div className={s.tile}>
          <p>Quotations waiting for your answer</p>
          <strong>{o.quotations_awaiting_answer}</strong>
          <p>
            <Link href="/portal/quotations">See quotations</Link>
          </p>
        </div>
      </div>
      <Section title="Invoices to pay">
        {open.data.length ? (
          <Table
            label="Invoices to pay"
            head={
              <tr>
                <th>Invoice</th>
                <th>Due</th>
                <th>Status</th>
                <th className={s.num}>Balance due</th>
              </tr>
            }
          >
            {open.data.map((i) => (
              <tr key={i.id}>
                <td>
                  <Link href={`/portal/invoices/${i.id}`}>{i.number}</Link>
                </td>
                <td>{formatDate(i.due_date)}</td>
                <td>
                  <Badge tone={INVOICE_STATUS[i.status].tone}>{INVOICE_STATUS[i.status].label}</Badge>
                </td>
                <td className={s.num}>{formatMoney(i.balance_due, i.currency)}</td>
              </tr>
            ))}
          </Table>
        ) : (
          <EmptyState title="All paid" body="You have no invoices waiting for payment." />
        )}
      </Section>
    </>
  );
}
