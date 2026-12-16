"use client";

import { useState } from "react";
import { formatDate, formatMoney } from "@/lib/format";
import type { PortalStatement } from "@/lib/portal";
import {
  Actions,
  Alert,
  ButtonLink,
  Field,
  Input,
  Loading,
  PageHeader,
  Row,
  Select,
  Table,
} from "@/components/ui";
import { usePortalData } from "../portal-context";
import s from "../portal.module.css";

const monthStart = (d: string) => `${d.slice(0, 8)}01`;

/** Statement of account for a date range, with a PDF download. */
export default function PortalStatementPage() {
  const [range, setRange] = useState<{ from?: string; to?: string; currency?: string }>({});
  const q = new URLSearchParams(Object.entries(range).filter(([, v]) => v) as [string, string][]).toString();
  const { data, error } = usePortalData<PortalStatement>(`/portal/statement${q ? `?${q}` : ""}`);
  const pdfQuery = new URLSearchParams({
    ...(data ? { from: data.from, to: data.to, currency: data.currency } : {}),
    format: "pdf",
  }).toString();
  return (
    <>
      <PageHeader
        title="Statement"
        description="Everything billed, paid and credited in a period, with the running balance."
        actions={
          data ? <ButtonLink href={`/api/v1/portal/statement?${pdfQuery}`}>Download PDF</ButtonLink> : null
        }
      />
      {error ? <Alert>{error}</Alert> : null}
      {!data ? (
        <Loading />
      ) : (
        <>
          <Row>
            <Field label="From" htmlFor="st-from">
              <Input
                id="st-from"
                type="date"
                value={range.from ?? data.from}
                onChange={(e) => setRange({ ...range, from: e.target.value || monthStart(data.to) })}
              />
            </Field>
            <Field label="To" htmlFor="st-to">
              <Input
                id="st-to"
                type="date"
                value={range.to ?? data.to}
                onChange={(e) => setRange({ ...range, to: e.target.value || undefined })}
              />
            </Field>
            {data.currencies.length > 1 ? (
              <Field label="Currency" htmlFor="st-cur">
                <Select
                  id="st-cur"
                  value={data.currency}
                  onChange={(e) => setRange({ ...range, currency: e.target.value })}
                >
                  {data.currencies.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </Select>
              </Field>
            ) : null}
          </Row>
          <Table
            label="Statement"
            head={
              <tr>
                <th>Date</th>
                <th>Reference</th>
                <th>Details</th>
                <th className={s.num}>Debit</th>
                <th className={s.num}>Credit</th>
                <th className={s.num}>Balance</th>
              </tr>
            }
          >
            <tr>
              <td>{formatDate(data.from)}</td>
              <td />
              <td>Opening balance</td>
              <td />
              <td />
              <td className={s.num}>{formatMoney(data.opening_balance, data.currency)}</td>
            </tr>
            {data.entries.map((e, i) => (
              <tr key={i}>
                <td>{formatDate(e.date)}</td>
                <td>{e.reference}</td>
                <td>{e.description}</td>
                <td className={s.num}>{Number(e.debit) ? formatMoney(e.debit, data.currency) : ""}</td>
                <td className={s.num}>{Number(e.credit) ? formatMoney(e.credit, data.currency) : ""}</td>
                <td className={s.num}>{formatMoney(e.balance, data.currency)}</td>
              </tr>
            ))}
            <tr>
              <td>{formatDate(data.to)}</td>
              <td />
              <td>
                <strong>Closing balance</strong>
              </td>
              <td className={s.num}>{formatMoney(data.total_debits, data.currency)}</td>
              <td className={s.num}>{formatMoney(data.total_credits, data.currency)}</td>
              <td className={s.num}>
                <strong data-testid="closing-balance">
                  {formatMoney(data.closing_balance, data.currency)}
                </strong>
              </td>
            </tr>
          </Table>
          <Actions>
            <span className="muted">
              Open invoices {formatMoney(data.outstanding_invoices, data.currency)} · unapplied payments and
              credits {formatMoney(data.unapplied_credits, data.currency)}
            </span>
          </Actions>
        </>
      )}
    </>
  );
}
