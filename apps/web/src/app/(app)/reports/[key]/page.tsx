"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { formatDate, formatMoney, humanize } from "@/lib/format";
import type { Pipeline } from "@/lib/crm";
import {
  INVOICE_STATUSES,
  REPORT_FILTERS,
  type ReportColumn,
  type ReportResult,
  type ReportRow,
} from "@/lib/reports";
import { paymentMethodsFor } from "@/lib/billing";
import { useSession } from "@/lib/session";
import { qs } from "@/lib/use-paged";
import { useResource } from "@/lib/use-resource";
import {
  Alert,
  ButtonLink,
  EmptyState,
  Field,
  Input,
  Loading,
  PageHeader,
  Panel,
  Select,
  Table,
} from "@/components/ui";
import { crmStyles as s, MemberSelect, useMembers } from "@/components/crm/common";
import { numCell } from "@/components/billing/billing";

const RIGHT: ReportColumn["type"][] = ["number", "money", "percent"];

function cell(col: ReportColumn, row: ReportRow) {
  const v = row[col.key];
  if (v === null || v === undefined || v === "") return "—";
  switch (col.type) {
    case "money":
      return formatMoney(String(v), String(row.currency));
    case "percent":
      return `${v}%`;
    case "date":
      return formatDate(String(v));
    case "text":
      return col.key === "status" || col.key === "method" ? humanize(String(v)) : String(v);
    default:
      return String(v);
  }
}

/** One report: filters, the table with drill-down links, totals per currency, and CSV export. */
export default function ReportPage() {
  const { key } = useParams<{ key: string }>();
  const { pack } = useSession();
  const f = REPORT_FILTERS[key] ?? { dates: "range" };
  const { members } = useMembers();
  const pipelines = useResource<Pipeline[]>(f.pipeline ? "/pipelines" : null);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [owner, setOwner] = useState("");
  const [currency, setCurrency] = useState("");
  const [status, setStatus] = useState("");
  const [groupBy, setGroupBy] = useState("owner");
  const [pipeline, setPipeline] = useState("");
  const query = qs({
    from: f.dates === "range" ? from : "",
    to: f.dates !== "none" ? to : "",
    owner_member_id: f.owner ? owner : "",
    currency: f.currency && /^[A-Z]{3}$/.test(currency) ? currency : "",
    status: f.status ? status : "",
    group_by: f.groupBy ? groupBy : "",
    pipeline_id: f.pipeline ? pipeline : "",
  });
  const report = useResource<ReportResult>(`/reports/${key}${query}`);
  const r = report.data;
  const csvHref = `/api/v1/reports/${key}${query ? `${query}&` : "?"}format=csv`;
  const linkFor = (row: ReportRow) =>
    r?.link && row[r.link.key] ? r.link.path.replace("{id}", String(row[r.link.key])) : null;

  return (
    <>
      <PageHeader
        title={r?.title ?? "Report"}
        description={r?.description}
        actions={
          <>
            <ButtonLink href="/reports">All reports</ButtonLink>
            {r ? <ButtonLink href={csvHref}>Export CSV</ButtonLink> : null}
          </>
        }
      />
      <div className={s.toolbar}>
        {f.dates === "range" ? (
          <Field label="From" htmlFor="r-from">
            <Input id="r-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
        ) : null}
        {f.dates !== "none" ? (
          <Field label={f.dates === "as_of" ? "As of" : "To"} htmlFor="r-to">
            <Input id="r-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </Field>
        ) : null}
        {f.owner ? (
          <Field label="Owner" htmlFor="r-owner">
            <MemberSelect
              id="r-owner"
              value={owner}
              onChange={setOwner}
              members={members}
              allowAll="Everyone I can see"
            />
          </Field>
        ) : null}
        {f.pipeline ? (
          <Field label="Pipeline" htmlFor="r-pipeline">
            <Select id="r-pipeline" value={pipeline} onChange={(e) => setPipeline(e.target.value)}>
              <option value="">All pipelines</option>
              {(pipelines.data ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        {f.groupBy ? (
          <Field label="Group by" htmlFor="r-group">
            <Select id="r-group" value={groupBy} onChange={(e) => setGroupBy(e.target.value)}>
              <option value="owner">Owner</option>
              <option value="source">Source</option>
              <option value="lost_reason">Lost reason</option>
            </Select>
          </Field>
        ) : null}
        {f.status ? (
          <Field label={f.status === "method" ? "Method" : "Status"} htmlFor="r-status">
            <Select id="r-status" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All</option>
              {f.status === "method"
                ? paymentMethodsFor(pack).map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))
                : INVOICE_STATUSES.map((st) => (
                    <option key={st} value={st}>
                      {humanize(st)}
                    </option>
                  ))}
            </Select>
          </Field>
        ) : null}
        {f.currency ? (
          <Field label="Currency" htmlFor="r-currency">
            <Input
              id="r-currency"
              value={currency}
              maxLength={3}
              placeholder="All"
              style={{ width: 90 }}
              onChange={(e) => setCurrency(e.target.value.toUpperCase())}
            />
          </Field>
        ) : null}
      </div>
      {report.error ? <Alert>{report.error.message}</Alert> : null}
      {!r ? (
        report.error ? null : (
          <Loading />
        )
      ) : (
        <>
          <p className="muted" style={{ margin: "0 0 12px", fontSize: 13 }} data-testid="report-period">
            {r.period && "from" in r.period
              ? `${formatDate(r.period.from)} – ${formatDate(r.period.to)}`
              : r.period
                ? `As of ${formatDate(r.period.as_of)}`
                : null}
          </p>
          {r.notes.map((n) => (
            <Alert key={n} tone="info">
              {n}
            </Alert>
          ))}
          {r.rows.length ? (
            <Table
              label={r.title}
              head={
                <tr>
                  {r.columns.map((c) => (
                    <th key={c.key} style={RIGHT.includes(c.type) ? { textAlign: "right" } : undefined}>
                      {c.label}
                    </th>
                  ))}
                </tr>
              }
            >
              {r.rows.map((row, i) => {
                const href = linkFor(row);
                return (
                  <tr key={i}>
                    {r.columns.map((c, j) => (
                      <td key={c.key} style={RIGHT.includes(c.type) ? numCell : undefined}>
                        {j === 0 && href ? <Link href={href}>{cell(c, row)}</Link> : cell(c, row)}
                      </td>
                    ))}
                  </tr>
                );
              })}
              {r.totals.map((row, i) => (
                <tr key={`t${i}`} data-testid="report-total">
                  {r.columns.map((c) => (
                    <td key={c.key} style={{ ...(RIGHT.includes(c.type) ? numCell : {}), fontWeight: 600 }}>
                      {row[c.key] === null || row[c.key] === undefined ? "" : cell(c, row)}
                    </td>
                  ))}
                </tr>
              ))}
            </Table>
          ) : (
            <EmptyState
              title="Nothing to show"
              body="No records match these filters. Try a wider date range."
            />
          )}
          <Panel title="How this is worked out">
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>
              Figures come straight from the stored documents and are limited to the records your role lets
              you see. Each currency has its own total; no amounts are converted. Dates follow your
              organization&apos;s timezone.
            </p>
          </Panel>
        </>
      )}
    </>
  );
}
