"use client";

import Link from "next/link";
import { useState } from "react";
import { formatDate, formatMoney } from "@/lib/format";
import { useSession } from "@/lib/session";
import type { Subscription, SubscriptionKind } from "@/lib/subscriptions";
import { qs, useDebounced, usePaged } from "@/lib/use-paged";
import { Alert, ButtonLink, EmptyState, Input, Loading, PageHeader, Table, Tabs } from "@/components/ui";
import { LoadMore, crmStyles as s } from "@/components/crm/common";
import { numCell } from "@/components/billing/billing";
import { SubscriptionStatusBadge } from "@/components/billing/recurring";

type StatusFilter = "live" | "past_due" | "";

/**
 * Recurring billing: subscriptions (contracts on a plan, with trials, terms, proration and
 * failed-payment handling) and recurring invoice schedules (the same lines every period).
 */
export default function SubscriptionsPage() {
  const { can } = useSession();
  const [kind, setKind] = useState<SubscriptionKind>("subscription");
  const [status, setStatus] = useState<StatusFilter>("live");
  const [q, setQ] = useState("");
  const search = useDebounced(q);
  const list = usePaged<Subscription>(
    `/subscriptions${qs({ kind, status: status || undefined, q: search })}`,
  );
  const noun = kind === "subscription" ? "subscription" : "schedule";
  return (
    <>
      <PageHeader
        title="Recurring billing"
        description="Subscriptions and repeating invoices. VEYRA Sales raises each period's invoice on its first day."
        actions={
          can("invoice:write") ? (
            <>
              {can("product:write") ? (
                <ButtonLink href="/subscription-plans" variant="ghost">
                  Plans
                </ButtonLink>
              ) : null}
              <ButtonLink href={`/subscriptions/new?kind=${kind}`} variant="primary">
                {kind === "subscription" ? "New subscription" : "New schedule"}
              </ButtonLink>
            </>
          ) : null
        }
      />
      <div className={s.toolbar}>
        <Tabs
          label="Kind"
          value={kind}
          onChange={setKind}
          options={[
            { value: "subscription", label: "Subscriptions" },
            { value: "schedule", label: "Recurring invoices" },
          ]}
        />
        <Tabs
          label="Status"
          value={status}
          onChange={setStatus}
          options={[
            { value: "live", label: "Current" },
            ...(kind === "subscription" ? [{ value: "past_due" as const, label: "Past due" }] : []),
            { value: "", label: "All" },
          ]}
        />
        <Input
          className={s.search}
          type="search"
          placeholder="Search name or customer"
          aria-label="Search recurring billing"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      {list.error ? <Alert>{list.error.message}</Alert> : null}
      {list.loading && !list.items.length ? (
        <Loading />
      ) : !list.items.length ? (
        <EmptyState
          title={`No ${noun}s`}
          body={
            kind === "subscription"
              ? "Put a customer on a plan: invoices are raised every period, with trials, renewals and payment follow-up."
              : "Repeat an invoice every week, month, quarter or year until an end date or a number of invoices."
          }
        />
      ) : (
        <Table
          label={kind === "subscription" ? "Subscriptions" : "Recurring invoices"}
          head={
            <tr>
              <th>Name</th>
              <th>Customer</th>
              <th>Frequency</th>
              <th style={{ textAlign: "right" }}>Per period, before tax</th>
              <th>Next invoice</th>
              <th>Status</th>
            </tr>
          }
        >
          {list.items.map((x) => (
            <tr key={x.id}>
              <td>
                <Link href={`/subscriptions/${x.id}`} className={s.cellMain}>
                  {x.name}
                </Link>
              </td>
              <td>{x.company_name}</td>
              <td>{x.frequency_label}</td>
              <td style={numCell}>{formatMoney(x.amount_before_tax, x.currency)}</td>
              <td>{x.next_billing_date && x.status !== "paused" ? formatDate(x.next_billing_date) : "—"}</td>
              <td>
                <SubscriptionStatusBadge status={x.status} cancelAtEnd={x.cancel_at_period_end} />
              </td>
            </tr>
          ))}
        </Table>
      )}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={() => void list.loadMore()} />
    </>
  );
}
