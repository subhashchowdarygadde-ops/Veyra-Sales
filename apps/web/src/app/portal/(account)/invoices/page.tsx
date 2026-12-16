"use client";

import Link from "next/link";
import { useState } from "react";
import { INVOICE_STATUS } from "@/lib/billing";
import { formatDate, formatMoney } from "@/lib/format";
import type { PortalInvoiceRow } from "@/lib/portal";
import { Alert, Badge, EmptyState, Loading, PageHeader, Table, Tabs } from "@/components/ui";
import { usePortalData } from "../portal-context";
import s from "../portal.module.css";

type Filter = "all" | "open" | "paid";

export default function PortalInvoicesPage() {
  const [filter, setFilter] = useState<Filter>("all");
  const { data, error } = usePortalData<PortalInvoiceRow[]>(`/portal/invoices?status=${filter}`);
  return (
    <>
      <PageHeader
        title="Invoices"
        description="Every invoice issued to you. Open one to download it or pay online."
      />
      <Tabs<Filter>
        label="Show"
        value={filter}
        onChange={setFilter}
        options={[
          { value: "all", label: "All" },
          { value: "open", label: "To pay" },
          { value: "paid", label: "Paid" },
        ]}
      />
      {error ? <Alert>{error}</Alert> : null}
      {!data ? (
        <Loading />
      ) : data.length ? (
        <Table
          label="Invoices"
          head={
            <tr>
              <th>Invoice</th>
              <th>Date</th>
              <th>Due</th>
              <th>Status</th>
              <th className={s.num}>Total</th>
              <th className={s.num}>Balance due</th>
              <th />
            </tr>
          }
        >
          {data.map((i) => (
            <tr key={i.id}>
              <td>
                <Link href={`/portal/invoices/${i.id}`}>{i.number}</Link>
              </td>
              <td>{formatDate(i.issue_date)}</td>
              <td>{formatDate(i.due_date)}</td>
              <td>
                <Badge tone={INVOICE_STATUS[i.status].tone}>{INVOICE_STATUS[i.status].label}</Badge>
              </td>
              <td className={s.num}>{formatMoney(i.grand_total, i.currency)}</td>
              <td className={s.num}>{formatMoney(i.balance_due, i.currency)}</td>
              <td>
                <a href={`/api/v1/portal/invoices/${i.id}/pdf?download=1`}>PDF</a>
              </td>
            </tr>
          ))}
        </Table>
      ) : (
        <EmptyState title="No invoices" body="Nothing matches this view." />
      )}
    </>
  );
}
