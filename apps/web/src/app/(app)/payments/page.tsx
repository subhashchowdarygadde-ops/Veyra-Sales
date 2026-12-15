"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { methodLabel, type Payment } from "@/lib/billing";
import { formatDate, formatMoney } from "@/lib/format";
import { useSession } from "@/lib/session";
import { qs, useDebounced, usePaged } from "@/lib/use-paged";
import { Alert, Badge, Button, EmptyState, Input, Loading, PageHeader, Table, Tabs } from "@/components/ui";
import { LoadMore, crmStyles as s } from "@/components/crm/common";
import { RecordPaymentDialog, numCell } from "@/components/billing/billing";

type Filter = "" | "unallocated" | "completed" | "reversed";

export default function PaymentsPage() {
  const { can } = useSession();
  const router = useRouter();
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("");
  const [recording, setRecording] = useState(false);
  const search = useDebounced(q);
  const list = usePaged<Payment>(
    `/payments${qs({
      q: search,
      status: filter === "completed" || filter === "reversed" ? filter : undefined,
      unallocated: filter === "unallocated" ? "true" : undefined,
    })}`,
  );
  return (
    <>
      <PageHeader
        title="Payments received"
        description="Bank transfers, UPI, cheques and cash recorded against customer invoices."
        actions={
          can("payment:record") ? (
            <Button variant="primary" onClick={() => setRecording(true)}>
              Record payment
            </Button>
          ) : null
        }
      />
      <div className={s.toolbar}>
        <Tabs
          label="Filter"
          value={filter}
          onChange={setFilter}
          options={[
            { value: "", label: "All" },
            { value: "unallocated", label: "With unused credit" },
            { value: "completed", label: "Completed" },
            { value: "reversed", label: "Reversed" },
          ]}
        />
        <Input
          className={s.search}
          type="search"
          placeholder="Search receipt, customer or reference"
          aria-label="Search payments"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      {list.error ? <Alert>{list.error.message}</Alert> : null}
      {list.loading && !list.items.length ? (
        <Loading />
      ) : !list.items.length ? (
        <EmptyState title="No payments" body="Record a payment when money arrives from a customer." />
      ) : (
        <Table
          label="Payments"
          head={
            <tr>
              <th>Receipt</th>
              <th>Customer</th>
              <th>Date</th>
              <th>Method</th>
              <th style={{ textAlign: "right" }}>Amount</th>
              <th style={{ textAlign: "right" }}>Unused credit</th>
            </tr>
          }
        >
          {list.items.map((p) => (
            <tr key={p.id}>
              <td>
                <Link href={`/payments/${p.id}`} className={s.cellMain}>
                  {p.number}
                </Link>
                {p.status === "reversed" ? <Badge tone="danger">Reversed</Badge> : null}
              </td>
              <td>{p.company_name}</td>
              <td>{formatDate(p.payment_date)}</td>
              <td>
                {methodLabel(p.method)}
                {p.reference ? <span className={s.cellSub}>{p.reference}</span> : null}
              </td>
              <td style={numCell}>{formatMoney(p.amount, p.currency)}</td>
              <td style={numCell}>
                {p.unallocated === "0.00" ? "—" : formatMoney(p.unallocated, p.currency)}
              </td>
            </tr>
          ))}
        </Table>
      )}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={() => void list.loadMore()} />
      <RecordPaymentDialog
        open={recording}
        onClose={() => setRecording(false)}
        onDone={(p) => router.push(`/payments/${p.id}`)}
      />
    </>
  );
}
