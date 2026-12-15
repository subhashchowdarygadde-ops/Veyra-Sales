"use client";

import Link from "next/link";
import { CheckCircle2, Circle } from "lucide-react";
import { useSession } from "@/lib/session";
import { useResource } from "@/lib/use-resource";
import { Loading, PageHeader, Panel, Section } from "@/components/ui";
import { ActivityRow } from "@/components/crm/activity-panel";
import { crmStyles as cs } from "@/components/crm/common";
import type { Activity, Pipeline } from "@/lib/crm";
import { formatMoneyList } from "@/lib/format";
import { fromMinor, toMinor } from "@/lib/billing";

/**
 * Dashboard: setup checklist and the CRM action center (activities due, follow-ups, pipeline),
 * all computed from real data. Billing metrics arrive with the billing modules; no placeholder
 * numbers are shown in the meantime.
 */
export default function DashboardPage() {
  const session = useSession();
  const { me, can, pack } = session;
  const gst = useResource<unknown[]>(can("org:read") ? "/tax-registrations" : null);
  const members = useResource<unknown[]>(can("member:read") ? "/members" : null);
  const teams = useResource<unknown[]>(can("team:read") ? "/teams" : null);
  const org = me.organizations.find((o) => o.id === me.active_organization_id);

  const steps = [
    {
      done: (gst.data?.length ?? 0) > 0,
      label: `Add your ${pack.taxLabel} registration`,
      href: "/settings/tax-registrations",
      show: can("org:read") && session.org?.tax_regime !== "none",
    },
    {
      done: (members.data?.length ?? 0) > 1,
      label: "Invite your team",
      href: "/settings/members",
      show: can("member:read"),
    },
    {
      done: (teams.data?.length ?? 0) > 0,
      label: "Group people into teams",
      href: "/settings/teams",
      show: can("team:read"),
    },
  ].filter((s) => s.show);
  const loading = gst.loading || members.loading || teams.loading;

  return (
    <>
      <PageHeader
        title={`Good to see you, ${me.user.name.split(" ")[0]}`}
        description={org ? `${org.display_name} workspace` : undefined}
      />
      {steps.length ? (
        <Section title="Finish setting up">
          {loading ? (
            <Loading />
          ) : (
            <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 10 }}>
              {steps.map((s) => (
                <li key={s.href} style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  {s.done ? (
                    <CheckCircle2 size={18} color="var(--success-600)" aria-label="Done" />
                  ) : (
                    <Circle size={18} color="var(--n-300)" aria-label="To do" />
                  )}
                  {s.done ? <span className="muted">{s.label}</span> : <Link href={s.href}>{s.label}</Link>}
                </li>
              ))}
            </ul>
          )}
        </Section>
      ) : null}
      <ActionCenter />
    </>
  );
}

interface BoardSummary {
  stages: {
    id: string;
    name: string;
    kind: string;
    deal_count: number;
    totals: { currency: string; value: string; weighted_value: string }[];
  }[];
}

function ActionCenter() {
  const { can } = useSession();
  const canActivities = can("activity:read");
  const summary = useResource<{ overdue: number; today: number; upcoming: number }>(
    canActivities ? "/activities/summary" : null,
  );
  const due = useResource<Activity[]>(canActivities ? "/activities?view=today&limit=5" : null);
  const overdue = useResource<Activity[]>(canActivities ? "/activities?view=overdue&limit=5" : null);
  const followUps = useResource<unknown[]>(can("lead:read") ? "/leads?follow_up_due=true&limit=100" : null);
  const pipelines = useResource<Pipeline[]>(can("deal:read") ? "/pipelines" : null);
  const main = pipelines.data?.find((p) => p.is_default);
  const board = useResource<BoardSummary>(main ? `/pipelines/${main.id}/board?per_stage=1` : null);
  if (!canActivities && !can("deal:read")) return null;
  const open = board.data?.stages.filter((s) => s.kind === "open") ?? [];
  // Pipeline value per currency, summed exactly; currencies are never added together.
  const sum = (key: "value" | "weighted_value") => {
    const by = new Map<string, bigint>();
    for (const st of open)
      for (const t of st.totals) by.set(t.currency, (by.get(t.currency) ?? 0n) + toMinor(t[key], t.currency));
    return [...by].map(([currency, v]) => ({ currency, value: fromMinor(v, currency) }));
  };
  const reload = () => {
    void due.reload();
    void overdue.reload();
    void summary.reload();
  };

  return (
    <>
      <dl className={cs.stats}>
        {summary.data ? (
          <>
            <div className={cs.stat}>
              <dt>Overdue</dt>
              <dd style={{ color: summary.data.overdue ? "var(--danger-600)" : undefined }}>
                {summary.data.overdue}
              </dd>
            </div>
            <div className={cs.stat}>
              <dt>Due today</dt>
              <dd>{summary.data.today}</dd>
            </div>
          </>
        ) : null}
        {followUps.data ? (
          <div className={cs.stat}>
            <dt>Lead follow-ups due</dt>
            <dd>
              <Link href="/leads">{followUps.data.length >= 100 ? "100+" : followUps.data.length}</Link>
            </dd>
          </div>
        ) : null}
        {board.data ? (
          <>
            <div className={cs.stat}>
              <dt>Open pipeline ({open.reduce((n, s) => n + s.deal_count, 0)} deals)</dt>
              <dd>{formatMoneyList(sum("value"))}</dd>
            </div>
            <div className={cs.stat}>
              <dt>Weighted pipeline</dt>
              <dd>{formatMoneyList(sum("weighted_value"))}</dd>
            </div>
          </>
        ) : null}
      </dl>
      {canActivities ? (
        <Panel title="Needs your attention">
          {(overdue.data?.length ?? 0) + (due.data?.length ?? 0) === 0 ? (
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>
              Nothing overdue or due today. <Link href="/activities">See all activities</Link>
            </p>
          ) : (
            <ul className={cs.timeline} aria-label="Needs your attention">
              {[
                ...(overdue.data ?? []),
                ...(due.data ?? []).filter((a) => !overdue.data?.some((o) => o.id === a.id)),
              ].map((a) => (
                <ActivityRow key={a.id} a={a} onChanged={reload} showContext />
              ))}
            </ul>
          )}
        </Panel>
      ) : null}
    </>
  );
}


