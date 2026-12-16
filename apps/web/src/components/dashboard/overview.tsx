"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useState } from "react";
import { formatDate, formatMoney, formatMoneyList } from "@/lib/format";
import type { Pipeline } from "@/lib/crm";
import {
  PERIOD_LABEL,
  presetRange,
  type ActionList,
  type Dashboard,
  type DealItem,
  type InvoiceItem,
  type PeriodPreset,
  type QuotationItem,
} from "@/lib/dashboard";
import { useSession } from "@/lib/session";
import { qs } from "@/lib/use-paged";
import { useResource } from "@/lib/use-resource";
import { Alert, Field, Input, Loading, Panel, Section, Select } from "@/components/ui";
import { crmStyles as cs, MemberSelect, useMembers } from "@/components/crm/common";

type Money = { currency: string; value: string }[];

function Stat({
  label,
  value,
  href,
  tone,
}: {
  label: string;
  value: ReactNode;
  href?: string;
  tone?: "danger";
}) {
  return (
    <div className={cs.stat}>
      <dt>{label}</dt>
      <dd style={{ color: tone === "danger" ? "var(--danger-600)" : undefined }}>
        {href ? <Link href={href}>{value}</Link> : value}
      </dd>
    </div>
  );
}

const moneyOr = (values: Money, base: string) =>
  values.length ? formatMoneyList(values) : formatMoney("0", base);
const pct = (v: string | null) => (v === null ? "—" : `${v}%`);

/**
 * Sales and billing metrics plus the action center, for a period and owner, team and pipeline
 * filters. Tiles link to the report that explains them; list rows link to the record.
 */
export function Overview() {
  const { can } = useSession();
  const [preset, setPreset] = useState<PeriodPreset>("this_month");
  const [custom, setCustom] = useState({ from: "", to: "" });
  const [owner, setOwner] = useState("");
  const [team, setTeam] = useState("");
  const [pipeline, setPipeline] = useState("");
  const [today, setToday] = useState<string | null>(null);
  const { members } = useMembers();
  const teams = useResource<{ id: string; name: string }[]>(can("team:read") ? "/teams" : null);
  const pipelines = useResource<Pipeline[]>(can("deal:read") ? "/pipelines" : null);

  const range =
    preset === "custom"
      ? { from: custom.from, to: custom.to }
      : today && preset !== "this_month"
        ? presetRange(preset, today)
        : { from: "", to: "" }; // this month: the API's default, in the organization's timezone
  const res = useResource<Dashboard>(
    `/dashboard${qs({ ...range, owner_member_id: owner, team_id: team, pipeline_id: pipeline })}`,
  );
  const d = res.data;
  if (d && d.today !== today) setToday(d.today);
  if (!d && !res.error) return <Loading />;

  return (
    <>
      <div className={cs.toolbar} role="group" aria-label="Dashboard filters">
        <Field label="Period" htmlFor="d-period">
          <Select id="d-period" value={preset} onChange={(e) => setPreset(e.target.value as PeriodPreset)}>
            {(Object.keys(PERIOD_LABEL) as PeriodPreset[]).map((p) => (
              <option key={p} value={p}>
                {PERIOD_LABEL[p]}
              </option>
            ))}
          </Select>
        </Field>
        {preset === "custom" ? (
          <>
            <Field label="From" htmlFor="d-from">
              <Input
                id="d-from"
                type="date"
                value={custom.from}
                onChange={(e) => setCustom({ ...custom, from: e.target.value })}
              />
            </Field>
            <Field label="To" htmlFor="d-to">
              <Input
                id="d-to"
                type="date"
                value={custom.to}
                onChange={(e) => setCustom({ ...custom, to: e.target.value })}
              />
            </Field>
          </>
        ) : null}
        {members.length > 1 ? (
          <Field label="Owner" htmlFor="d-owner">
            <MemberSelect
              id="d-owner"
              value={owner}
              onChange={setOwner}
              members={members}
              allowAll="Everyone I can see"
            />
          </Field>
        ) : null}
        {teams.data?.length ? (
          <Field label="Team" htmlFor="d-team">
            <Select id="d-team" value={team} onChange={(e) => setTeam(e.target.value)}>
              <option value="">All teams</option>
              {teams.data.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        {(pipelines.data?.length ?? 0) > 1 ? (
          <Field label="Pipeline" htmlFor="d-pipeline">
            <Select id="d-pipeline" value={pipeline} onChange={(e) => setPipeline(e.target.value)}>
              <option value="">All pipelines</option>
              {pipelines.data!.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
      </div>
      {res.error ? <Alert>{res.error.message}</Alert> : null}
      {d ? (
        <>
          <p className="muted" style={{ margin: "0 0 12px", fontSize: 13 }} data-testid="dashboard-period">
            {formatDate(d.period.from)} – {formatDate(d.period.to)}. Pipeline, outstanding and the lists below
            are as of today.
          </p>
          <ActionCenter d={d} />
          {d.leads || d.deals ? <SalesMetrics d={d} /> : null}
          {d.invoices ? <BillingMetrics d={d} /> : null}
        </>
      ) : null}
    </>
  );
}

function SalesMetrics({ d }: { d: Dashboard }) {
  const { leads, deals } = d;
  const by = deals?.by_currency ?? [];
  const pick = (k: "pipeline_value" | "weighted_value" | "won_value") =>
    by.filter((c) => k !== "won_value" || c.won_deals).map((c) => ({ currency: c.currency, value: c[k] }));
  const avg = by
    .filter((c) => c.average_deal_size)
    .map((c) => ({ currency: c.currency, value: c.average_deal_size! }));
  return (
    <Section title="Sales">
      <dl className={cs.stats} aria-label="Sales metrics">
        {leads ? (
          <>
            <Stat label="Total leads" value={leads.total} href="/leads" />
            <Stat label="New leads" value={leads.new} href="/reports/lead_sources" />
            <Stat label="Qualified leads" value={leads.qualified} href="/leads" />
            <Stat
              label="Lead conversion"
              value={pct(leads.conversion_rate)}
              href="/reports/lead_conversion"
            />
          </>
        ) : null}
        {deals ? (
          <>
            <Stat label="Open deals" value={deals.open} href="/deals" />
            <Stat
              label="Pipeline value"
              value={moneyOr(pick("pipeline_value"), d.base_currency)}
              href="/reports/pipeline"
            />
            <Stat
              label="Weighted pipeline"
              value={moneyOr(pick("weighted_value"), d.base_currency)}
              href="/reports/pipeline"
            />
            <Stat
              label="Deals won"
              value={`${deals.won} · ${moneyOr(pick("won_value"), d.base_currency)}`}
              href="/reports/win_loss"
            />
            <Stat label="Deals lost" value={deals.lost} href="/reports/win_loss" />
            <Stat label="Win rate" value={pct(deals.win_rate)} href="/reports/win_loss" />
            <Stat label="Average deal size" value={avg.length ? formatMoneyList(avg) : "—"} />
            <Stat
              label="Sales cycle"
              value={deals.sales_cycle_days ? `${deals.sales_cycle_days} days` : "—"}
            />
          </>
        ) : null}
      </dl>
    </Section>
  );
}

function BillingMetrics({ d }: { d: Dashboard }) {
  const inv = d.invoices!;
  const pick = (k: "invoiced" | "collected" | "outstanding" | "overdue") =>
    inv.by_currency.filter((c) => Number(c[k]) !== 0).map((c) => ({ currency: c.currency, value: c[k] }));
  const overdueMoney = pick("overdue");
  return (
    <Section title="Billing">
      <dl className={cs.stats} aria-label="Billing metrics">
        <Stat label="Invoices issued" value={inv.issued} href="/reports/invoice_register" />
        <Stat label="Paid" value={inv.paid} href="/invoices" />
        <Stat label="Partly paid" value={inv.partially_paid} href="/invoices" />
        <Stat label="Unpaid" value={inv.unpaid} href="/invoices" />
        <Stat
          label="Overdue (issued in period)"
          value={inv.overdue}
          tone={inv.overdue ? "danger" : undefined}
        />
        <Stat
          label="Invoiced"
          value={moneyOr(pick("invoiced"), d.base_currency)}
          href="/reports/invoice_register"
        />
        <Stat
          label="Collected"
          value={moneyOr(pick("collected"), d.base_currency)}
          href="/reports/payment_register"
        />
        <Stat
          label="Outstanding today"
          value={moneyOr(pick("outstanding"), d.base_currency)}
          href="/receivables"
        />
        <Stat
          label="Overdue today"
          value={moneyOr(overdueMoney, d.base_currency)}
          href="/receivables"
          tone={overdueMoney.length ? "danger" : undefined}
        />
      </dl>
    </Section>
  );
}

function ListPanel<T>({
  title,
  why,
  list,
  render,
  more,
}: {
  title: string;
  why: string;
  list: ActionList<T>;
  render: (item: T) => ReactNode;
  more?: string;
}) {
  if (!list) return null;
  return (
    <Panel
      title={`${title} (${list.count})`}
      actions={list.count > list.items.length && more ? <Link href={more}>See all</Link> : undefined}
    >
      <p className="muted" style={{ margin: "0 0 8px", fontSize: 13 }}>
        {why}
      </p>
      {list.items.length ? (
        <ul className={cs.list} aria-label={title}>
          {list.items.map(render)}
        </ul>
      ) : (
        <p className="muted" style={{ margin: 0, fontSize: 13 }}>
          Nothing here right now.
        </p>
      )}
    </Panel>
  );
}

const Row = ({ href, main, sub, right }: { href: string; main: string; sub: string; right: string }) => (
  <li style={{ justifyContent: "space-between", gap: 12 }}>
    <span>
      <Link href={href} className={cs.cellMain}>
        {main}
      </Link>
      <span className={cs.cellSub}>{sub}</span>
    </span>
    <span style={{ fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>{right}</span>
  </li>
);

function ActionCenter({ d }: { d: Dashboard }) {
  const a = d.actions;
  const t = d.thresholds;
  const deal = (x: DealItem, sub: string) => (
    <Row
      key={x.id}
      href={`/deals/${x.id}`}
      main={x.name}
      sub={`${x.number} · ${x.company ?? "No company"} · ${sub}`}
      right={formatMoney(x.value, x.currency)}
    />
  );
  const invoice = (x: InvoiceItem, sub: string) => (
    <Row
      key={x.id}
      href={`/invoices/${x.id}`}
      main={x.number}
      sub={`${x.company} · ${sub}`}
      right={formatMoney(x.balance, x.currency)}
    />
  );
  const anything = Object.values(a).some((l) => l !== null);
  if (!anything) return null;
  return (
    <Section title="Action center">
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 12 }}>
        <ListPanel<InvoiceItem>
          title="Overdue invoices"
          why="Money that should already be in. Send a reminder or record the payment."
          list={a.overdue_invoices}
          more="/receivables"
          render={(x) => invoice(x, `${x.days_overdue} days overdue`)}
        />
        <ListPanel<InvoiceItem>
          title="Invoices due soon"
          why={`Due within ${t.due_soon_days} days. A nudge now avoids chasing later.`}
          list={a.invoices_due_soon}
          more="/invoices"
          render={(x) => invoice(x, `due ${formatDate(x.due_date)}`)}
        />
        <ListPanel<QuotationItem>
          title="Quotations awaiting answer"
          why="Sent and still valid. Follow up before they expire."
          list={a.quotations_awaiting_response}
          more="/quotations"
          render={(x) => (
            <Row
              key={x.id}
              href={`/quotations/${x.id}`}
              main={x.number}
              sub={`${x.company} · valid until ${formatDate(x.valid_until)}`}
              right={formatMoney(x.total, x.currency)}
            />
          )}
        />
        <ListPanel<DealItem>
          title="Deals without a next step"
          why="Open deals with no task, call, meeting or follow-up planned."
          list={a.deals_without_next_activity}
          more="/deals"
          render={(x) => deal(x, `${x.stage} · ${x.owner}`)}
        />
        <ListPanel<DealItem>
          title="Deals going quiet"
          why={`No activity or stage change for ${t.stale_deal_days} days.`}
          list={a.stale_deals}
          more="/deals"
          render={(x) => deal(x, `last touched ${formatDate(x.last_activity_at)}`)}
        />
        <ListPanel<DealItem>
          title="Recently won"
          why={`Won in the last ${t.recent_win_days} days. Raise the quotation, order or invoice.`}
          list={a.recently_won}
          more="/reports/win_loss"
          render={(x) => deal(x, `won ${formatDate(x.won_at)} · ${x.owner}`)}
        />
      </div>
    </Section>
  );
}
