"use client";

import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { useState } from "react";
import { isZero, todayIso, type Statement } from "@/lib/billing";
import { formatDate, formatMoney } from "@/lib/format";
import { useResource } from "@/lib/use-resource";
import { Alert, ButtonLink, Field, Input, Loading, PageHeader, Select, Table } from "@/components/ui";
import { crmStyles as s } from "@/components/crm/common";
import { numCell } from "@/components/billing/billing";

/**
 * Customer statement of account for a period: opening balance, every transaction, closing balance.
 * A statement is in one currency; a customer billed in several currencies has one statement each.
 */
export default function StatementPage() {
  const { id } = useParams<{ id: string }>();
  const today = todayIso();
  const [from, setFrom] = useState(`${today.slice(0, 8)}01`);
  const [to, setTo] = useState(today);
  const params = useSearchParams();
  const [currency, setCurrency] = useState(params.get("currency") ?? "");
  const q = `from=${from}&to=${to}${currency ? `&currency=${currency}` : ""}`;
  const st = useResource<Statement>(`/companies/${id}/statement?${q}`);
  const d = st.data;
  return (
    <>
      <div className={s.crumbs}>
        <Link href="/receivables">Receivables</Link> /{" "}
        {d ? <Link href={`/companies/${id}`}>{d.customer.name}</Link> : "Customer"} / Statement
      </div>
      <PageHeader
        title={d ? `Statement: ${d.customer.name}` : "Statement"}
        description="Invoices, payments, credit notes and refunds in the period, with a running balance."
        actions={
          <>
            <ButtonLink href={`/api/v1/companies/${id}/statement?${q}&format=csv`}>Export CSV</ButtonLink>
            <ButtonLink variant="primary" href={`/api/v1/companies/${id}/statement?${q}&format=pdf`}>
              Download PDF
            </ButtonLink>
          </>
        }
      />
      <div className={s.toolbar}>
        <div style={{ display: "flex", gap: 12 }}>
          <Field label="From" htmlFor="st-from">
            <Input id="st-from" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label="To" htmlFor="st-to">
            <Input id="st-to" type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
          </Field>
          {d && d.currencies.length > 1 ? (
            <Field label="Currency" htmlFor="st-currency">
              <Select id="st-currency" value={d.currency} onChange={(e) => setCurrency(e.target.value)}>
                {d.currencies.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </Select>
            </Field>
          ) : null}
        </div>
      </div>
      {st.error ? <Alert>{st.error.message}</Alert> : null}
      {!d ? (
        <Loading />
      ) : (
        <>
          <dl className={s.stats}>
            <div className={s.stat}>
              <dt>Opening balance</dt>
              <dd>{formatMoney(d.opening_balance, d.currency)}</dd>
            </div>
            <div className={s.stat}>
              <dt>Invoiced</dt>
              <dd>{formatMoney(d.total_debits, d.currency)}</dd>
            </div>
            <div className={s.stat}>
              <dt>Received and credited</dt>
              <dd>{formatMoney(d.total_credits, d.currency)}</dd>
            </div>
            <div className={s.stat}>
              <dt>Closing balance</dt>
              <dd data-testid="closing-balance">{formatMoney(d.closing_balance, d.currency)}</dd>
            </div>
          </dl>
          <Table
            label="Statement"
            head={
              <tr>
                <th>Date</th>
                <th>Reference</th>
                <th>Description</th>
                <th style={{ textAlign: "right" }}>Debit</th>
                <th style={{ textAlign: "right" }}>Credit</th>
                <th style={{ textAlign: "right" }}>Balance</th>
              </tr>
            }
          >
            <tr>
              <td>{formatDate(d.from)}</td>
              <td />
              <td>Opening balance</td>
              <td />
              <td />
              <td style={numCell}>{formatMoney(d.opening_balance, d.currency)}</td>
            </tr>
            {d.entries.map((e, i) => (
              <tr key={`${e.reference}-${i}`}>
                <td>{formatDate(e.date)}</td>
                <td>{e.reference}</td>
                <td>{e.description}</td>
                <td style={numCell}>{isZero(e.debit) ? "" : formatMoney(e.debit, d.currency)}</td>
                <td style={numCell}>{isZero(e.credit) ? "" : formatMoney(e.credit, d.currency)}</td>
                <td style={numCell}>{formatMoney(e.balance, d.currency)}</td>
              </tr>
            ))}
            <tr>
              <td>{formatDate(d.to)}</td>
              <td />
              <td>
                <strong>Closing balance</strong>
              </td>
              <td style={numCell}>{formatMoney(d.total_debits, d.currency)}</td>
              <td style={numCell}>{formatMoney(d.total_credits, d.currency)}</td>
              <td style={{ ...numCell, fontWeight: 600 }}>{formatMoney(d.closing_balance, d.currency)}</td>
            </tr>
          </Table>
          <p className="muted" style={{ fontSize: 13 }}>
            Closing balance = unpaid invoices ({formatMoney(d.outstanding_invoices, d.currency)}) less unused customer
            credit ({formatMoney(d.unapplied_credits, d.currency)}).
          </p>
        </>
      )}
    </>
  );
}
