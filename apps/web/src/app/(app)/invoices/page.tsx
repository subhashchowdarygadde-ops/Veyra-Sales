"use client";

import Link from "next/link";
import { useState } from "react";
import type { Invoice } from "@/lib/billing";
import { formatDate, formatMoney } from "@/lib/format";
import { useSession } from "@/lib/session";
import { qs, useDebounced, usePaged } from "@/lib/use-paged";
import { Alert, ButtonLink, EmptyState, Input, Loading, PageHeader, Table, Tabs } from "@/components/ui";
import { LoadMore, crmStyles as s } from "@/components/crm/common";
import { InvoiceStatusBadge, numCell } from "@/components/billing/billing";

type Filter = "" | "draft" | "open" | "overdue" | "partially_paid" | "paid" | "void";
const FILTERS: { value: Filter; label: string }[] = [
  { value: "", label: "All" },
  { value: "draft", label: "Draft" },
  { value: "open", label: "Unpaid" },
  { value: "overdue", label: "Overdue" },
  { value: "partially_paid", label: "Partly paid" },
  { value: "paid", label: "Paid" },
  { value: "void", label: "Void" },
];

export default function InvoicesPage() {
  const { can } = useSession();
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<Filter>("");
  const search = useDebounced(q);
  const list = usePaged<Invoice>(`/invoices${qs({ q: search, status })}`);
  return (
    <>
      <PageHeader
        title="Invoices"
        description="GST tax invoices. A number is given when an invoice is issued; issued invoices cannot be edited."
        actions={
          can("invoice:write") ? (
            <ButtonLink variant="primary" href="/invoices/new">
              New invoice
            </ButtonLink>
          ) : null
        }
      />
      <div className={s.toolbar}>
        <Tabs label="Status" value={status} options={FILTERS} onChange={setStatus} />
        <Input
          className={s.search}
          type="search"
          placeholder="Search number or customer"
          aria-label="Search invoices"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      {list.error ? <Alert>{list.error.message}</Alert> : null}
      {list.loading && !list.items.length ? (
        <Loading />
      ) : !list.items.length ? (
        <EmptyState
          title="No invoices"
          body="Create an invoice directly, or from a sales order or an accepted quotation."
        />
      ) : (
        <Table
          label="Invoices"
          head={
            <tr>
              <th>Number</th>
              <th>Customer</th>
              <th>Status</th>
              <th>Date</th>
              <th>Due</th>
              <th style={{ textAlign: "right" }}>Total</th>
              <th style={{ textAlign: "right" }}>Balance due</th>
            </tr>
          }
        >
          {list.items.map((i) => (
            <tr key={i.id}>
              <td>
                <Link href={`/invoices/${i.id}`} className={s.cellMain}>
                  {i.number ?? "Draft"}
                </Link>
                <span className={s.cellSub}>
                  {i.sales_order_number
                    ? `From ${i.sales_order_number}`
                    : i.quotation_number
                      ? `From ${i.quotation_number}`
                      : ""}
                  {i.customer_po_number ? ` · PO ${i.customer_po_number}` : ""}
                </span>
              </td>
              <td>{i.company_name}</td>
              <td>
                <InvoiceStatusBadge status={i.effective_status} />
                {i.is_overdue ? <span className={s.cellSub}>{i.days_overdue} days overdue</span> : null}
              </td>
              <td>{formatDate(i.issue_date)}</td>
              <td>{formatDate(i.due_date)}</td>
              <td style={numCell}>{formatMoney(i.grand_total, i.currency)}</td>
              <td style={numCell}>
                {i.status === "draft" || i.status === "void" ? "—" : formatMoney(i.balance_due, i.currency)}
              </td>
            </tr>
          ))}
        </Table>
      )}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={() => void list.loadMore()} />
    </>
  );
}
