"use client";

import Link from "next/link";
import { formatDate, formatMoney } from "@/lib/format";
import type { PortalQuotationRow } from "@/lib/portal";
import { QUOTATION_STATUS } from "@/lib/sales";
import { Alert, Badge, EmptyState, Loading, PageHeader, Table } from "@/components/ui";
import { usePortalData } from "../portal-context";
import s from "../portal.module.css";

export default function PortalQuotationsPage() {
  const { data, error } = usePortalData<PortalQuotationRow[]>("/portal/quotations");
  return (
    <>
      <PageHeader
        title="Quotations"
        description="Quotations sent to you. Open one to accept or decline it."
      />
      {error ? <Alert>{error}</Alert> : null}
      {!data ? (
        <Loading />
      ) : data.length ? (
        <Table
          label="Quotations"
          head={
            <tr>
              <th>Quotation</th>
              <th>Date</th>
              <th>Valid until</th>
              <th>Status</th>
              <th className={s.num}>Total</th>
            </tr>
          }
        >
          {data.map((q) => (
            <tr key={q.id}>
              <td>
                <Link href={`/portal/quotations/${q.id}`}>{q.number}</Link>
              </td>
              <td>{formatDate(q.issue_date)}</td>
              <td>{formatDate(q.valid_until)}</td>
              <td>
                <Badge tone={QUOTATION_STATUS[q.status].tone}>{QUOTATION_STATUS[q.status].label}</Badge>
              </td>
              <td className={s.num}>{formatMoney(q.grand_total, q.currency)}</td>
            </tr>
          ))}
        </Table>
      ) : (
        <EmptyState title="No quotations" body="Quotations sent to you will appear here." />
      )}
    </>
  );
}
