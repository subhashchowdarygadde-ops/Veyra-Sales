"use client";

import { useState } from "react";
import type { Activity } from "@/lib/crm";
import { qs, usePaged } from "@/lib/use-paged";
import { useResource } from "@/lib/use-resource";
import { Alert, EmptyState, Loading, PageHeader, Panel, Tabs } from "@/components/ui";
import { ActivityRow } from "@/components/crm/activity-panel";
import { LoadMore, crmStyles as s } from "@/components/crm/common";

type View = "my" | "today" | "overdue" | "upcoming" | "completed";
const EMPTY: Record<View, string> = {
  my: "Nothing open is assigned to you.",
  today: "Nothing is due today.",
  overdue: "Nothing is overdue. Nice work.",
  upcoming: "Nothing scheduled after today.",
  completed: "No completed activities yet.",
};

/**
 * Activity center. Activities are always linked to a lead, contact, company or deal; create them
 * from that record's page so they appear on its timeline.
 */
export default function ActivitiesPage() {
  const [view, setView] = useState<View>("today");
  const summary = useResource<{ overdue: number; today: number; upcoming: number; open: number }>(
    "/activities/summary",
  );
  const list = usePaged<Activity>(`/activities${qs({ view, limit: 50 })}`);
  const refresh = () => {
    void list.reload();
    void summary.reload();
  };

  return (
    <>
      <PageHeader
        title="Activities"
        description="Tasks, calls, meetings and follow-ups across your records."
      />
      <div className={s.toolbar}>
        <Tabs
          label="Activity view"
          value={view}
          onChange={setView}
          options={[
            { value: "today", label: "Today", count: summary.data?.today },
            { value: "overdue", label: "Overdue", count: summary.data?.overdue },
            { value: "upcoming", label: "Upcoming", count: summary.data?.upcoming },
            { value: "my", label: "All my open", count: summary.data?.open },
            { value: "completed", label: "Completed" },
          ]}
        />
      </div>
      {list.error ? <Alert>{list.error.message}</Alert> : null}
      <Panel title={view === "my" ? "My open activities" : `${view.charAt(0).toUpperCase()}${view.slice(1)}`}>
        {list.loading && !list.items.length ? (
          <Loading />
        ) : !list.items.length ? (
          <EmptyState title="All clear" body={EMPTY[view]} />
        ) : (
          <ul className={s.timeline} aria-label="Activities">
            {list.items.map((a) => (
              <ActivityRow key={a.id} a={a} onChanged={refresh} showContext />
            ))}
          </ul>
        )}
        <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={() => void list.loadMore()} />
      </Panel>
    </>
  );
}
