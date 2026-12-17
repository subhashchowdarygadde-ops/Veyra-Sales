"use client";

import Link from "next/link";
import { CheckCircle2, Circle } from "lucide-react";
import { useSession } from "@/lib/session";
import { useResource } from "@/lib/use-resource";
import { Alert, Loading, PageHeader, Panel, Section } from "@/components/ui";
import { ActivityRow } from "@/components/crm/activity-panel";
import { crmStyles as cs } from "@/components/crm/common";
import type { Activity } from "@/lib/crm";
import { Overview } from "@/components/dashboard/overview";

/**
 * Dashboard (spec §4.1, ADR-0011): setup checklist, the user's own follow-ups, then sales and
 * billing metrics and the action center for the chosen period and filters. Every figure comes from
 * the API for the records the user's role can see; blocks the role cannot see are not shown.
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
      <MyFollowUps />
      {can("dashboard:read") ? (
        <Overview />
      ) : (
        <Alert tone="info">
          Your role doesn’t include the dashboard figures. Use the menu to open the parts of VEYRA Sales you
          work in, or ask an administrator if you need more access.
        </Alert>
      )}
    </>
  );
}

/** Follow-ups assigned to the signed-in user: overdue and due today (spec §4.1 action center). */
function MyFollowUps() {
  const { can } = useSession();
  const canActivities = can("activity:read");
  const summary = useResource<{ overdue: number; today: number; upcoming: number }>(
    canActivities ? "/activities/summary" : null,
  );
  const due = useResource<Activity[]>(canActivities ? "/activities?view=today&limit=5" : null);
  const overdue = useResource<Activity[]>(canActivities ? "/activities?view=overdue&limit=5" : null);
  const followUps = useResource<unknown[]>(can("lead:read") ? "/leads?follow_up_due=true&limit=100" : null);
  if (!canActivities) return null;
  const reload = () => {
    void due.reload();
    void overdue.reload();
    void summary.reload();
  };
  const items = [
    ...(overdue.data ?? []),
    ...(due.data ?? []).filter((a) => !overdue.data?.some((o) => o.id === a.id)),
  ];
  return (
    <Panel
      title="Your follow-ups"
      actions={
        <span className="muted" style={{ fontSize: 13 }} data-testid="my-follow-ups">
          {summary.data ? (
            <>
              <span style={{ color: summary.data.overdue ? "var(--danger-600)" : undefined }}>
                {summary.data.overdue} overdue
              </span>{" "}
              · {summary.data.today} due today
            </>
          ) : null}
          {followUps.data ? (
            <>
              {" "}
              ·{" "}
              <Link href="/leads">
                {followUps.data.length >= 100 ? "100+" : followUps.data.length} lead follow-ups due
              </Link>
            </>
          ) : null}
        </span>
      }
    >
      {items.length === 0 ? (
        <p className="muted" style={{ margin: 0, fontSize: 13 }}>
          Nothing overdue or due today. <Link href="/activities">See all activities</Link>
        </p>
      ) : (
        <ul className={cs.timeline} aria-label="Needs your attention">
          {items.map((a) => (
            <ActivityRow key={a.id} a={a} onChanged={reload} showContext />
          ))}
        </ul>
      )}
    </Panel>
  );
}
