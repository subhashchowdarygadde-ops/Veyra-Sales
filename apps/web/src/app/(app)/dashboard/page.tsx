"use client";

import Link from "next/link";
import { CheckCircle2, Circle } from "lucide-react";
import { useSession } from "@/lib/session";
import { useResource } from "@/lib/use-resource";
import { Loading, PageHeader, Section } from "@/components/ui";

/**
 * Phase 1 dashboard: a real setup checklist driven by the organization's data.
 * Sales and billing metrics and the action center arrive with their modules (Phases 2–6);
 * no placeholder numbers are shown in the meantime.
 */
export default function DashboardPage() {
  const { me, can } = useSession();
  const gst = useResource<unknown[]>(can("org:read") ? "/gst-registrations" : null);
  const members = useResource<unknown[]>(can("member:read") ? "/members" : null);
  const teams = useResource<unknown[]>(can("team:read") ? "/teams" : null);
  const org = me.organizations.find((o) => o.id === me.active_organization_id);

  const steps = [
    {
      done: (gst.data?.length ?? 0) > 0,
      label: "Add your GST registration",
      href: "/settings/gst",
      show: can("org:read"),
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
      <Section title="What's next">
        <p className="muted" style={{ margin: 0 }}>
          Leads, companies, contacts, deals and pipelines are the next modules to arrive. Your action center
          (follow-ups due, deals without a next step, overdue invoices) will appear here as they do.
        </p>
      </Section>
    </>
  );
}
