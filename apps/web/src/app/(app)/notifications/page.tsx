"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiPost } from "@/lib/api";
import { formatTimestamp } from "@/lib/format";
import type { AppNotification } from "@/lib/notifications";
import { usePaged } from "@/lib/use-paged";
import { useSubmit } from "@/lib/use-submit";
import { Alert, Button, ButtonLink, EmptyState, Loading, PageHeader, Tabs } from "@/components/ui";
import { crmStyles as cs } from "@/components/crm/common";

/** The signed-in member's notifications from the automation rules (ADR-0012). */
export default function NotificationsPage() {
  const router = useRouter();
  const [view, setView] = useState<"all" | "unread">("all");
  const list = usePaged<AppNotification>(`/notifications${view === "unread" ? "?unread=true" : ""}`);
  const { run, busy, error } = useSubmit();

  const open = async (n: AppNotification) => {
    if (!n.read_at) await run(() => apiPost(`/notifications/${n.id}/read`));
    if (n.link_path) router.push(n.link_path);
    else void list.reload();
  };

  return (
    <>
      <PageHeader
        title="Notifications"
        description="Reminders and updates from your organization's automation rules."
        actions={
          <>
            <ButtonLink href="/settings/automation">Automation rules</ButtonLink>
            <Button
              loading={busy}
              onClick={() => void run(() => apiPost("/notifications/read-all")).then(() => list.reload())}
            >
              Mark all as read
            </Button>
          </>
        }
      />
      {error ? <Alert>{error}</Alert> : null}
      <div className={cs.toolbar}>
        <Tabs
          label="Show"
          value={view}
          onChange={setView}
          options={[
            { value: "all", label: "All" },
            { value: "unread", label: "Unread" },
          ]}
        />
      </div>
      {list.error ? <Alert>{list.error.message}</Alert> : null}
      {list.loading && !list.items.length ? (
        <Loading />
      ) : list.items.length ? (
        <ul className={cs.list} aria-label="Notifications">
          {list.items.map((n) => (
            <li key={n.id} style={{ alignItems: "flex-start", gap: 12 }}>
              <span
                aria-hidden
                style={{
                  width: 8,
                  height: 8,
                  marginTop: 7,
                  borderRadius: 4,
                  flex: "none",
                  background: n.read_at ? "transparent" : "var(--accent-600)",
                }}
              />
              <span style={{ flex: 1 }}>
                <button
                  type="button"
                  onClick={() => void open(n)}
                  className={cs.cellMain}
                  style={{
                    background: "none",
                    border: 0,
                    padding: 0,
                    cursor: "pointer",
                    textAlign: "left",
                    color: "var(--accent-700)",
                    fontWeight: n.read_at ? 400 : 600,
                  }}
                >
                  {n.title}
                </button>
                {n.body ? <span className={cs.cellSub}>{n.body}</span> : null}
              </span>
              <span className="muted" style={{ fontSize: 12, whiteSpace: "nowrap" }}>
                {formatTimestamp(n.created_at)}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState
          title={view === "unread" ? "All caught up" : "No notifications yet"}
          body="Reminders about follow-ups, quiet deals, expiring quotations, overdue invoices and payments appear here."
        />
      )}
      {list.hasMore ? (
        <div style={{ marginTop: 12 }}>
          <Button onClick={() => void list.loadMore()} loading={list.loading}>
            Show more
          </Button>
        </div>
      ) : null}
    </>
  );
}
