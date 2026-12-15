"use client";

import Link from "next/link";
import { useState } from "react";
import { formatDate, formatMoney } from "@/lib/format";
import { QUOTATION_STATUS, type Quotation, type QuotationStatus } from "@/lib/sales";
import { useSession } from "@/lib/session";
import { qs, useDebounced, usePaged } from "@/lib/use-paged";
import {
  Alert,
  Badge,
  ButtonLink,
  EmptyState,
  Input,
  Loading,
  PageHeader,
  Table,
  Tabs,
} from "@/components/ui";
import { LoadMore, crmStyles as s } from "@/components/crm/common";

type Filter = "" | QuotationStatus;
const FILTERS: { value: Filter; label: string }[] = [
  { value: "", label: "All" },
  { value: "draft", label: "Draft" },
  { value: "sent", label: "Sent" },
  { value: "accepted", label: "Accepted" },
  { value: "rejected", label: "Rejected" },
  { value: "expired", label: "Expired" },
];

export default function QuotationsPage() {
  const { can } = useSession();
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<Filter>("");
  const search = useDebounced(q);
  const list = usePaged<Quotation>(`/quotations${qs({ q: search, status })}`);
  return (
    <>
      <PageHeader
        title="Quotations"
        description="Prepare, send and track quotations. Sent versions are locked; revisions keep the history."
        actions={
          can("quotation:write") ? (
            <ButtonLink variant="primary" href="/quotations/new">
              New quotation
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
          aria-label="Search quotations"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      {list.error ? <Alert>{list.error.message}</Alert> : null}
      {list.loading && !list.items.length ? (
        <Loading />
      ) : !list.items.length ? (
        <EmptyState
          title={q || status ? "No matching quotations" : "No quotations yet"}
          body={
            q || status ? "Try another filter." : "Create a quotation from a deal or start a new one here."
          }
        />
      ) : (
        <Table
          label="Quotations"
          head={
            <tr>
              <th>Number</th>
              <th>Customer</th>
              <th>Status</th>
              <th>Issued</th>
              <th>Valid until</th>
              <th style={{ textAlign: "right" }}>Total</th>
              <th>Owner</th>
            </tr>
          }
        >
          {list.items.map((x) => (
            <tr key={x.id}>
              <td>
                <Link href={`/quotations/${x.id}`} className={s.cellMain}>
                  {x.number}
                </Link>
                <span className={s.cellSub}>
                  v{x.version}
                  {x.deal_name ? ` · ${x.deal_name}` : ""}
                </span>
              </td>
              <td>{x.company_name}</td>
              <td>
                <Badge tone={QUOTATION_STATUS[x.effective_status].tone}>
                  {QUOTATION_STATUS[x.effective_status].label}
                </Badge>
              </td>
              <td>{formatDate(x.issue_date)}</td>
              <td>{formatDate(x.valid_until)}</td>
              <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                {formatMoney(x.grand_total, x.currency)}
              </td>
              <td>{x.owner_name ?? "—"}</td>
            </tr>
          ))}
        </Table>
      )}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={() => void list.loadMore()} />
    </>
  );
}
