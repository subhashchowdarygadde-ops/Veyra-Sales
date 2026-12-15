"use client";

import Link from "next/link";
import { useState } from "react";
import { apiPost } from "@/lib/api";
import { BUCKET_LABEL, isZero, todayIso, type Ageing } from "@/lib/billing";
import { formatDate, formatMoney, formatMoneyList } from "@/lib/format";
import { useSession } from "@/lib/session";
import { useResource } from "@/lib/use-resource";
import { useSubmit } from "@/lib/use-submit";
import {
  Alert,
  Button,
  ButtonLink,
  EmptyState,
  Field,
  Input,
  Loading,
  PageHeader,
  Panel,
  Table,
  Tabs,
} from "@/components/ui";
import { crmStyles as s } from "@/components/crm/common";
import { numCell } from "@/components/billing/billing";

/**
 * Who owes what, and for how long: receivables ageing as of any date, by customer or invoice.
 * Every figure belongs to one currency; totals are shown per currency and never added together.
 */
export default function ReceivablesPage() {
  const { can } = useSession();
  const [asOf, setAsOf] = useState(todayIso());
  const [view, setView] = useState<"customers" | "invoices">("customers");
  const [notice, setNotice] = useState<string | null>(null);
  const ageing = useResource<Ageing>(`/receivables/ageing?as_of=${asOf}`);
  const { run, busy, error } = useSubmit();
  const a = ageing.data;

  return (
    <>
      <PageHeader
        title="Receivables"
        description="Outstanding invoice balances by how long they are past due. Customer credit is shown separately."
        actions={
          <>
            <ButtonLink href={`/api/v1/receivables/ageing?as_of=${asOf}&format=csv`}>Export CSV</ButtonLink>
            {can("billing_settings:manage") ? (
              <Button
                loading={busy}
                onClick={() =>
                  void run(() => apiPost<{ sent: number }>("/receivables/reminders/run", {})).then(
                    (r) => r && setNotice(`Reminder run finished: ${r.sent} reminder(s) queued.`),
                  )
                }
              >
                Send due reminders now
              </Button>
            ) : null}
          </>
        }
      />
      {error ? <Alert>{error}</Alert> : null}
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      <div className={s.toolbar}>
        <Tabs
          label="View"
          value={view}
          onChange={setView}
          options={[
            { value: "customers", label: "By customer" },
            { value: "invoices", label: "By invoice" },
          ]}
        />
        <div style={{ width: 200 }}>
          <Field label="As of" htmlFor="as-of">
            <Input
              id="as-of"
              type="date"
              value={asOf}
              max={todayIso()}
              onChange={(e) => setAsOf(e.target.value)}
            />
          </Field>
        </div>
      </div>
      {ageing.error ? <Alert>{ageing.error.message}</Alert> : null}
      {!a ? (
        <Loading />
      ) : (
        <>
          <dl className={s.stats}>
            <div className={s.stat}>
              <dt>Outstanding</dt>
              <dd data-testid="total-outstanding">
                {a.totals.length
                  ? formatMoneyList(a.totals.map((t) => ({ currency: t.currency, value: t.outstanding })))
                  : formatMoney("0", a.base_currency)}
              </dd>
            </div>
            <div className={s.stat}>
              <dt>Overdue</dt>
              <dd
                style={{
                  color: a.totals.some((t) => !isZero(t.overdue)) ? "var(--danger, #b42318)" : undefined,
                }}
              >
                {a.totals.some((t) => !isZero(t.overdue))
                  ? formatMoneyList(
                      a.totals
                        .filter((t) => !isZero(t.overdue))
                        .map((t) => ({ currency: t.currency, value: t.overdue })),
                    )
                  : formatMoney("0", a.base_currency)}
              </dd>
            </div>
            <div className={s.stat}>
              <dt>Unused customer credit</dt>
              <dd>
                {a.totals.some((t) => !isZero(t.unapplied_credits))
                  ? formatMoneyList(
                      a.totals
                        .filter((t) => !isZero(t.unapplied_credits))
                        .map((t) => ({ currency: t.currency, value: t.unapplied_credits })),
                    )
                  : formatMoney("0", a.base_currency)}
              </dd>
            </div>
            <div className={s.stat}>
              <dt>Net receivable</dt>
              <dd>
                {a.totals.length
                  ? formatMoneyList(a.totals.map((t) => ({ currency: t.currency, value: t.net_balance })))
                  : formatMoney("0", a.base_currency)}
              </dd>
            </div>
          </dl>
          {view === "customers" ? (
            a.customers.length ? (
              <Table
                label="Ageing by customer"
                head={
                  <tr>
                    <th>Customer</th>
                    {a.buckets.map((b) => (
                      <th key={b} style={{ textAlign: "right" }}>
                        {BUCKET_LABEL[b]}
                      </th>
                    ))}
                    <th style={{ textAlign: "right" }}>Outstanding</th>
                    <th style={{ textAlign: "right" }}>Credit</th>
                  </tr>
                }
              >
                {a.customers.map((c) => (
                  <tr key={`${c.company_id}-${c.currency}`}>
                    <td>
                      <Link
                        href={`/companies/${c.company_id}/statement?currency=${c.currency}`}
                        className={s.cellMain}
                      >
                        {c.company_name}
                      </Link>
                      <span className={s.cellSub}>
                        {c.currency} · {c.open_invoices} open invoice(s)
                      </span>
                    </td>
                    {a.buckets.map((b) => (
                      <td key={b} style={numCell}>
                        {isZero(c[b]) ? "—" : formatMoney(c[b], c.currency)}
                      </td>
                    ))}
                    <td style={{ ...numCell, fontWeight: 600 }}>{formatMoney(c.outstanding, c.currency)}</td>
                    <td style={numCell}>
                      {isZero(c.unapplied_credits) ? "—" : formatMoney(c.unapplied_credits, c.currency)}
                    </td>
                  </tr>
                ))}
                {a.totals.map((t) => (
                  <tr key={`total-${t.currency}`}>
                    <td>
                      <strong>Total {t.currency}</strong>
                    </td>
                    {a.buckets.map((b) => (
                      <td key={b} style={{ ...numCell, fontWeight: 600 }}>
                        {formatMoney(t[b], t.currency)}
                      </td>
                    ))}
                    <td style={{ ...numCell, fontWeight: 600 }}>{formatMoney(t.outstanding, t.currency)}</td>
                    <td style={{ ...numCell, fontWeight: 600 }}>
                      {formatMoney(t.unapplied_credits, t.currency)}
                    </td>
                  </tr>
                ))}
              </Table>
            ) : (
              <EmptyState
                title="Nothing outstanding"
                body={`No unpaid invoices as of ${formatDate(asOf)}.`}
              />
            )
          ) : a.invoices.length ? (
            <Table
              label="Ageing by invoice"
              head={
                <tr>
                  <th>Invoice</th>
                  <th>Customer</th>
                  <th>Due</th>
                  <th>Days past due</th>
                  <th>Bucket</th>
                  <th style={{ textAlign: "right" }}>Total</th>
                  <th style={{ textAlign: "right" }}>Balance</th>
                </tr>
              }
            >
              {a.invoices.map((i) => (
                <tr key={i.id}>
                  <td>
                    <Link href={`/invoices/${i.id}`}>{i.number}</Link>
                  </td>
                  <td>{i.company_name}</td>
                  <td>{formatDate(i.due_date)}</td>
                  <td>{i.days_past_due > 0 ? i.days_past_due : "—"}</td>
                  <td>{BUCKET_LABEL[i.bucket]}</td>
                  <td style={numCell}>{formatMoney(i.grand_total, i.currency)}</td>
                  <td style={numCell}>{formatMoney(i.balance, i.currency)}</td>
                </tr>
              ))}
            </Table>
          ) : (
            <EmptyState title="Nothing outstanding" body={`No unpaid invoices as of ${formatDate(asOf)}.`} />
          )}
          <Panel title="How this is worked out">
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>
              Balances are rebuilt from the ledger as of the chosen date: payments, credit notes and reversals
              dated after it are ignored. Days past due count from the invoice due date. Voided invoices are
              excluded. Each currency is totalled on its own; no amounts are converted.
            </p>
          </Panel>
        </>
      )}
    </>
  );
}
