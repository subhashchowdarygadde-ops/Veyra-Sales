"use client";

import Link from "next/link";
import { useState } from "react";
import { CREDIT_NOTE_STATUS, CREDIT_REASONS, type CreditNote, type CreditNoteStatus } from "@/lib/billing";
import { formatDate, formatMoney } from "@/lib/format";
import { qs, useDebounced, usePaged } from "@/lib/use-paged";
import { Alert, Badge, EmptyState, Input, Loading, PageHeader, Table, Tabs } from "@/components/ui";
import { LoadMore, crmStyles as s } from "@/components/crm/common";
import { numCell } from "@/components/billing/billing";

export default function CreditNotesPage() {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<"" | CreditNoteStatus>("");
  const search = useDebounced(q);
  const list = usePaged<CreditNote>(`/credit-notes${qs({ q: search, status })}`);
  return (
    <>
      <PageHeader
        title="Credit notes"
        description="Reductions against issued invoices: discounts after sale, returns and corrections. Raise one from the invoice."
      />
      <div className={s.toolbar}>
        <Tabs
          label="Status"
          value={status}
          onChange={setStatus}
          options={[
            { value: "", label: "All" },
            { value: "draft", label: "Draft" },
            { value: "issued", label: "Issued" },
            { value: "void", label: "Void" },
          ]}
        />
        <Input
          className={s.search}
          type="search"
          placeholder="Search number, invoice or customer"
          aria-label="Search credit notes"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      {list.error ? <Alert>{list.error.message}</Alert> : null}
      {list.loading && !list.items.length ? (
        <Loading />
      ) : !list.items.length ? (
        <EmptyState title="No credit notes" body="Open an issued invoice and choose Credit note." />
      ) : (
        <Table
          label="Credit notes"
          head={
            <tr>
              <th>Number</th>
              <th>Customer</th>
              <th>Invoice</th>
              <th>Reason</th>
              <th>Status</th>
              <th>Date</th>
              <th style={{ textAlign: "right" }}>Total</th>
              <th style={{ textAlign: "right" }}>Unused</th>
            </tr>
          }
        >
          {list.items.map((c) => (
            <tr key={c.id}>
              <td>
                <Link href={`/credit-notes/${c.id}`} className={s.cellMain}>
                  {c.number ?? "Draft"}
                </Link>
              </td>
              <td>{c.company_name}</td>
              <td>
                <Link href={`/invoices/${c.invoice_id}`}>{c.invoice_number}</Link>
              </td>
              <td>{CREDIT_REASONS.find((r) => r.value === c.reason)?.label}</td>
              <td>
                <Badge tone={CREDIT_NOTE_STATUS[c.status].tone}>{CREDIT_NOTE_STATUS[c.status].label}</Badge>
              </td>
              <td>{formatDate(c.issue_date)}</td>
              <td style={numCell}>{formatMoney(c.grand_total, c.currency)}</td>
              <td style={numCell}>
                {c.status === "issued" && c.remaining !== "0.00" ? formatMoney(c.remaining, c.currency) : "—"}
              </td>
            </tr>
          ))}
        </Table>
      )}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={() => void list.loadMore()} />
    </>
  );
}
