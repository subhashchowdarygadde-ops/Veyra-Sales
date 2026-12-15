"use client";

import Link from "next/link";
import { useState } from "react";
import { apiPost } from "@/lib/api";
import { formatDateTime, formatMoney } from "@/lib/format";
import { ATTEMPT_STATUS, type AttemptStatus, type OnlineAttempt } from "@/lib/online";
import { useSession } from "@/lib/session";
import { useResource } from "@/lib/use-resource";
import { useSubmit } from "@/lib/use-submit";
import { qs } from "@/lib/use-paged";
import { Alert, Badge, Button, EmptyState, Loading, PageHeader, Table, Tabs } from "@/components/ui";
import { crmStyles as s } from "@/components/crm/common";
import { ReasonDialog, numCell } from "@/components/billing/billing";

type Filter = "" | "review" | AttemptStatus;

/**
 * Reconciliation view of online payments: every checkout, what the gateway reported, the receipt it
 * became, and the ones that need a person (amount differs, invoice already settled).
 */
export default function OnlinePaymentsPage() {
  const { can } = useSession();
  const [filter, setFilter] = useState<Filter>("");
  const list = useResource<{
    data: OnlineAttempt[];
    summary: { failed_events: number; pending_events: number };
  }>(
    `/online-payments${qs({
      needs_review: filter === "review" ? "true" : undefined,
      status: filter && filter !== "review" ? filter : undefined,
    })}`,
  );
  const { run, busy, error } = useSubmit();
  const [reviewing, setReviewing] = useState<OnlineAttempt | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const done = (msg: string) => {
    setReviewing(null);
    setNotice(msg);
    void list.reload();
  };
  return (
    <>
      <PageHeader
        title="Online payments"
        description="Checkouts customers started from invoice links, and what the payment gateway confirmed."
      />
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      {error && !reviewing ? <Alert>{error}</Alert> : null}
      {list.data?.summary.failed_events ? (
        <Alert>
          {list.data.summary.failed_events} gateway notification(s) could not be processed yet. VEYRA Sales
          retries them automatically.
        </Alert>
      ) : null}
      <div className={s.toolbar}>
        <Tabs
          label="Filter"
          value={filter}
          onChange={setFilter}
          options={[
            { value: "", label: "All" },
            { value: "review", label: "Needs review" },
            { value: "processing", label: "Being confirmed" },
            { value: "succeeded", label: "Paid" },
            { value: "failed", label: "Failed" },
          ]}
        />
      </div>
      {list.error ? <Alert>{list.error.message}</Alert> : null}
      {list.loading && !list.data ? (
        <Loading />
      ) : !list.data?.data.length ? (
        <EmptyState
          title="No online payments"
          body="When customers pay from an invoice link, each checkout appears here."
        />
      ) : (
        <Table
          label="Online payments"
          head={
            <tr>
              <th>Invoice</th>
              <th>Customer</th>
              <th>Started</th>
              <th>Status</th>
              <th>Receipt</th>
              <th style={{ textAlign: "right" }}>Amount</th>
              <th />
            </tr>
          }
        >
          {list.data.data.map((a) => {
            const st = ATTEMPT_STATUS[a.status];
            return (
              <tr key={a.id}>
                <td>
                  <Link href={`/invoices/${a.invoice_id}`} className={s.cellMain}>
                    {a.invoice_number}
                  </Link>
                </td>
                <td>{a.company_name}</td>
                <td>{formatDateTime(a.created_at)}</td>
                <td>
                  <Badge tone={st.tone}>{st.label}</Badge>
                  {a.needs_review ? <Badge tone="danger">Needs review</Badge> : null}
                  {a.review_reason || a.failure_message ? (
                    <span className={s.cellSub}>{a.review_reason ?? a.failure_message}</span>
                  ) : null}
                </td>
                <td>
                  {a.payment_id ? <Link href={`/payments/${a.payment_id}`}>{a.payment_number}</Link> : "—"}
                  {a.provider_payment_id ? <span className={s.cellSub}>{a.provider_payment_id}</span> : null}
                </td>
                <td style={numCell}>
                  {formatMoney(a.amount, a.currency)}
                  {a.amount_received && a.amount_received !== a.amount ? (
                    <span className={s.cellSub}>received {formatMoney(a.amount_received, a.currency)}</span>
                  ) : null}
                </td>
                <td>
                  {["open", "processing"].includes(a.status) && can("payment:record") ? (
                    <Button
                      variant="ghost"
                      disabled={busy}
                      onClick={() =>
                        void run(() => apiPost(`/online-payments/${a.id}/refresh`)).then(
                          (r) => r && done(`Checked ${a.invoice_number} with the gateway.`),
                        )
                      }
                    >
                      Check status
                    </Button>
                  ) : null}
                  {a.needs_review && can("payment:record") ? (
                    <Button variant="ghost" onClick={() => setReviewing(a)}>
                      Mark reviewed
                    </Button>
                  ) : null}
                </td>
              </tr>
            );
          })}
        </Table>
      )}
      <ReasonDialog
        open={!!reviewing}
        title={`Review ${reviewing?.invoice_number ?? ""}`}
        body={reviewing?.review_reason ?? ""}
        confirm="Mark reviewed"
        busy={busy}
        error={error}
        onClose={() => setReviewing(null)}
        onConfirm={(note) =>
          void run(() => apiPost(`/online-payments/${reviewing!.id}/resolve-review`, { note })).then(
            (r) => r && done("Marked as reviewed."),
          )
        }
      />
    </>
  );
}
