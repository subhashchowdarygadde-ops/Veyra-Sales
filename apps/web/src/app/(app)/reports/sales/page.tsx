"use client";

import { useState } from "react";
import { formatMoney, formatMoneyList, humanize } from "@/lib/format";
import { useSession } from "@/lib/session";
import {
  QUOTATION_STATUS,
  ORDER_STATUS,
  formatQty,
  type OrderStatus,
  type QuotationStatus,
} from "@/lib/sales";
import { qs } from "@/lib/use-paged";
import { useResource } from "@/lib/use-resource";
import { Alert, Badge, Field, Input, Loading, PageHeader, Panel, Table } from "@/components/ui";
import { crmStyles as s } from "@/components/crm/common";

type Values = { currency: string; value: string }[];

/** Sales report; values are per document currency and never converted or added across currencies. */
interface Report {
  from: string;
  to: string;
  base_currency: string;
  quotations: { status: QuotationStatus; count: number; values: Values }[];
  win_rate_percent: string | null;
  sales_orders: { status: OrderStatus; count: number; values: Values }[];
  top_products: {
    product_id: string | null;
    name: string;
    currency: string;
    quantity: string;
    taxable_value: string;
    quotations: number;
  }[];
  by_salesperson: {
    owner_member_id: string;
    name: string;
    accepted_count: number;
    accepted_values: Values;
  }[];
}

export default function SalesReportPage() {
  const { pack } = useSession();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const report = useResource<Report>(`/reports/sales${qs({ from, to })}`);
  const r = report.data;
  const accepted = r?.quotations.find((x) => x.status === "accepted");
  return (
    <>
      <PageHeader
        title="Sales report"
        description={`Quotation funnel, win rate, orders, products and salespeople. Totals include ${pack.taxLabel}; product values are before tax. Each currency is shown separately.`}
      />
      <div className={s.toolbar}>
        <Field label="From" htmlFor="r-from">
          <Input id="r-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label="To" htmlFor="r-to">
          <Input id="r-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </Field>
      </div>
      {report.error ? <Alert>{report.error.message}</Alert> : null}
      {!r ? (
        <Loading />
      ) : (
        <>
          <dl className={s.stats}>
            <div className={s.stat}>
              <dt>Quotations</dt>
              <dd>{r.quotations.reduce((n, x) => n + x.count, 0)}</dd>
            </div>
            <div className={s.stat}>
              <dt>Accepted value</dt>
              <dd>{accepted ? formatMoneyList(accepted.values) : formatMoney("0", r.base_currency)}</dd>
            </div>
            <div className={s.stat}>
              <dt>Win rate</dt>
              <dd>{r.win_rate_percent === null ? "—" : `${r.win_rate_percent}%`}</dd>
            </div>
            <div className={s.stat}>
              <dt>Sales orders</dt>
              <dd>
                {r.sales_orders.filter((o) => o.status !== "cancelled").reduce((n, x) => n + x.count, 0)}
              </dd>
            </div>
          </dl>
          <p className="muted" style={{ fontSize: 13 }}>
            {r.from} to {r.to}. Quotations are counted by first issue date; win rate is accepted out of
            accepted, rejected and expired.
          </p>
          <div className={s.detail}>
            <div>
              <Panel title="Quotations by status">
                <Table
                  label="Quotations by status"
                  head={
                    <tr>
                      <th>Status</th>
                      <th>Count</th>
                      <th style={{ textAlign: "right" }}>Value</th>
                    </tr>
                  }
                >
                  {r.quotations.map((x) => (
                    <tr key={x.status}>
                      <td>
                        <Badge tone={QUOTATION_STATUS[x.status].tone}>
                          {QUOTATION_STATUS[x.status].label}
                        </Badge>
                      </td>
                      <td>{x.count}</td>
                      <td style={{ textAlign: "right" }}>{formatMoneyList(x.values)}</td>
                    </tr>
                  ))}
                </Table>
              </Panel>
              <Panel title="Top products (accepted)">
                <Table
                  label="Top products"
                  head={
                    <tr>
                      <th>Product</th>
                      <th>Quantity</th>
                      <th>Quotations</th>
                      <th style={{ textAlign: "right" }}>Value before tax</th>
                    </tr>
                  }
                >
                  {r.top_products.map((p) => (
                    <tr key={`${p.product_id ?? p.name}-${p.currency}`}>
                      <td>{p.name}</td>
                      <td>{formatQty(p.quantity)}</td>
                      <td>{p.quotations}</td>
                      <td style={{ textAlign: "right" }}>{formatMoney(p.taxable_value, p.currency)}</td>
                    </tr>
                  ))}
                </Table>
              </Panel>
            </div>
            <div>
              <Panel title="Sales orders">
                <Table
                  label="Sales orders by status"
                  head={
                    <tr>
                      <th>Status</th>
                      <th>Count</th>
                      <th style={{ textAlign: "right" }}>Value</th>
                    </tr>
                  }
                >
                  {r.sales_orders.map((x) => (
                    <tr key={x.status}>
                      <td>{ORDER_STATUS[x.status]?.label ?? humanize(x.status)}</td>
                      <td>{x.count}</td>
                      <td style={{ textAlign: "right" }}>{formatMoneyList(x.values)}</td>
                    </tr>
                  ))}
                </Table>
              </Panel>
              <Panel title="Accepted by salesperson">
                <Table
                  label="Accepted by salesperson"
                  head={
                    <tr>
                      <th>Salesperson</th>
                      <th>Won</th>
                      <th style={{ textAlign: "right" }}>Value</th>
                    </tr>
                  }
                >
                  {r.by_salesperson.map((x) => (
                    <tr key={x.owner_member_id}>
                      <td>{x.name}</td>
                      <td>{x.accepted_count}</td>
                      <td style={{ textAlign: "right" }}>{formatMoneyList(x.accepted_values)}</td>
                    </tr>
                  ))}
                </Table>
              </Panel>
            </div>
          </div>
        </>
      )}
    </>
  );
}
