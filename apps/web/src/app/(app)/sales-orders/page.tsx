"use client";

import Link from "next/link";
import { useState } from "react";
import { formatDate, formatMoney } from "@/lib/format";
import { ORDER_STATUS, type OrderStatus, type SalesOrder } from "@/lib/sales";
import { qs, useDebounced, usePaged } from "@/lib/use-paged";
import { Alert, Badge, EmptyState, Input, Loading, PageHeader, Table, Tabs } from "@/components/ui";
import { LoadMore, crmStyles as s } from "@/components/crm/common";

type Filter = "" | OrderStatus;

export default function SalesOrdersPage() {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<Filter>("");
  const search = useDebounced(q);
  const list = usePaged<SalesOrder>(`/sales-orders${qs({ q: search, status })}`);
  return (
    <>
      <PageHeader
        title="Sales orders"
        description="Orders confirmed from accepted quotations. No stock or warehouse tracking."
      />
      <div className={s.toolbar}>
        <Tabs
          label="Status"
          value={status}
          onChange={setStatus}
          options={[
            { value: "", label: "All" },
            ...(Object.keys(ORDER_STATUS) as OrderStatus[]).map((k) => ({
              value: k,
              label: ORDER_STATUS[k].label,
            })),
          ]}
        />
        <Input
          className={s.search}
          type="search"
          placeholder="Search number, customer, PO"
          aria-label="Search sales orders"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      {list.error ? <Alert>{list.error.message}</Alert> : null}
      {list.loading && !list.items.length ? (
        <Loading />
      ) : !list.items.length ? (
        <EmptyState title="No sales orders" body="Create a sales order from an accepted quotation." />
      ) : (
        <Table
          label="Sales orders"
          head={
            <tr>
              <th>Number</th>
              <th>Customer</th>
              <th>Status</th>
              <th>Order date</th>
              <th>Expected delivery</th>
              <th style={{ textAlign: "right" }}>Total</th>
            </tr>
          }
        >
          {list.items.map((o) => (
            <tr key={o.id}>
              <td>
                <Link href={`/sales-orders/${o.id}`} className={s.cellMain}>
                  {o.number}
                </Link>
                <span className={s.cellSub}>
                  {o.quotation_number ? `From ${o.quotation_number}` : ""}
                  {o.customer_po_number ? ` · PO ${o.customer_po_number}` : ""}
                </span>
              </td>
              <td>{o.company_name}</td>
              <td>
                <Badge tone={ORDER_STATUS[o.status].tone}>{ORDER_STATUS[o.status].label}</Badge>
              </td>
              <td>{formatDate(o.order_date)}</td>
              <td>{formatDate(o.expected_delivery_date)}</td>
              <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                {formatMoney(o.grand_total, o.currency)}
              </td>
            </tr>
          ))}
        </Table>
      )}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={() => void list.loadMore()} />
    </>
  );
}
