"use client";

import { CalendarClock, CheckCircle2, MessageSquareText, Phone, Users, ListTodo, Bell } from "lucide-react";
import { useState, type FormEvent } from "react";
import { apiPost } from "@/lib/api";
import { ACTIVITY_TYPES, type Activity } from "@/lib/crm";
import { formatDateTime, fromLocalInput } from "@/lib/format";
import { useSession } from "@/lib/session";
import { usePaged, qs } from "@/lib/use-paged";
import { useSubmit } from "@/lib/use-submit";
import { Alert, Badge, Button, Field, Input, Loading, Panel, Row, Select, Textarea } from "@/components/ui";
import { LoadMore, crmStyles as s } from "./common";

export const ACTIVITY_ICON = {
  task: ListTodo,
  call: Phone,
  meeting: Users,
  follow_up: Bell,
  note: MessageSquareText,
} as const;

export type ActivityContext = Partial<Record<"lead_id" | "contact_id" | "company_id" | "deal_id", string>>;

export function ActivityRow({
  a,
  onChanged,
  showContext,
}: {
  a: Activity;
  onChanged: () => void;
  showContext?: boolean;
}) {
  const { can } = useSession();
  const { run, busy } = useSubmit();
  const Icon = ACTIVITY_ICON[a.type];
  const overdue = a.status === "open" && a.due_at && new Date(a.due_at) < new Date();
  const context = [a.deal_label, a.company_label, a.contact_label, a.lead_label].filter(Boolean)[0];
  async function toggle() {
    await run(() => apiPost(`/activities/${a.id}/${a.status === "open" ? "complete" : "reopen"}`));
    onChanged();
  }
  return (
    <li>
      <span className={s.icon} aria-hidden>
        <Icon size={13} />
      </span>
      <div>
        <span className={a.status === "completed" && a.type !== "note" ? s.done : s.cellMain}>{a.title}</span>
        {a.priority === "high" && a.status === "open" ? (
          <>
            {" "}
            <Badge tone="warning">High</Badge>
          </>
        ) : null}
        <span className={s.cellSub}>
          {a.type === "note" ? "Note" : ACTIVITY_TYPES.find((t) => t.value === a.type)?.label}
          {a.due_at && a.type !== "note" ? (
            <span className={overdue ? s.overdue : undefined}> · due {formatDateTime(a.due_at)}</span>
          ) : null}
          {a.type === "note" ? ` · ${formatDateTime(a.created_at)}` : null}
          {a.assigned_name ? ` · ${a.assigned_name}` : null}
          {showContext && context ? ` · ${context}` : null}
        </span>
        {a.description ? <span className={s.cellSub}>{a.description}</span> : null}
        {a.outcome ? <span className={s.cellSub}>Outcome: {a.outcome}</span> : null}
      </div>
      <div>
        {a.type !== "note" && can("activity:write") ? (
          <Button
            variant="ghost"
            onClick={() => void toggle()}
            loading={busy}
            aria-label={a.status === "open" ? `Complete ${a.title}` : `Reopen ${a.title}`}
          >
            {a.status === "open" ? <CheckCircle2 size={16} /> : "Reopen"}
          </Button>
        ) : null}
      </div>
    </li>
  );
}

export function ActivityForm({
  context,
  onCreated,
  onCancel,
}: {
  context: ActivityContext;
  onCreated: () => void;
  onCancel?: () => void;
}) {
  const [form, setForm] = useState({
    type: "task",
    title: "",
    due_at: "",
    priority: "normal",
    description: "",
  });
  const { busy, error, fieldErrors, run } = useSubmit();
  async function submit(e: FormEvent) {
    e.preventDefault();
    const res = await run(() =>
      apiPost("/activities", {
        ...context,
        type: form.type,
        title: form.title,
        priority: form.priority,
        description: form.description || null,
        due_at: form.type === "note" ? null : fromLocalInput(form.due_at),
      }),
    );
    if (res) {
      setForm({ type: "task", title: "", due_at: "", priority: "normal", description: "" });
      onCreated();
    }
  }
  return (
    <form onSubmit={submit} noValidate style={{ marginBottom: 12 }}>
      {error ? <Alert>{error}</Alert> : null}
      <Row>
        <Field label="Type" htmlFor="act_type">
          <Select
            id="act_type"
            value={form.type}
            onChange={(e) => setForm({ ...form, type: e.target.value })}
          >
            {ACTIVITY_TYPES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </Select>
        </Field>
        {form.type !== "note" ? (
          <Field label="Due" htmlFor="act_due" error={fieldErrors.due_at}>
            <Input
              id="act_due"
              type="datetime-local"
              value={form.due_at}
              onChange={(e) => setForm({ ...form, due_at: e.target.value })}
            />
          </Field>
        ) : (
          <span />
        )}
      </Row>
      <Field label={form.type === "note" ? "Note" : "Title"} htmlFor="act_title" error={fieldErrors.title}>
        <Input
          id="act_title"
          value={form.title}
          onChange={(e) => setForm({ ...form, title: e.target.value })}
        />
      </Field>
      <Field label="Details" htmlFor="act_desc">
        <Textarea
          id="act_desc"
          rows={2}
          value={form.description}
          onChange={(e) => setForm({ ...form, description: e.target.value })}
        />
      </Field>
      <div style={{ display: "flex", gap: 8, justifyContent: "space-between", alignItems: "center" }}>
        {form.type !== "note" ? (
          <label style={{ fontSize: 13, display: "flex", gap: 6, alignItems: "center" }}>
            <input
              type="checkbox"
              checked={form.priority === "high"}
              onChange={(e) => setForm({ ...form, priority: e.target.checked ? "high" : "normal" })}
            />
            High priority
          </label>
        ) : (
          <span />
        )}
        <div style={{ display: "flex", gap: 8 }}>
          {onCancel ? (
            <Button type="button" onClick={onCancel}>
              Cancel
            </Button>
          ) : null}
          <Button type="submit" variant="primary" loading={busy} disabled={!form.title.trim()}>
            {form.type === "note" ? "Add note" : "Add activity"}
          </Button>
        </div>
      </div>
    </form>
  );
}

/** Timeline of a record's activities and notes, with an inline form to add one. */
export function ActivityPanel({
  context,
  title = "Activities and notes",
}: {
  context: ActivityContext;
  title?: string;
}) {
  const { can } = useSession();
  const [adding, setAdding] = useState(false);
  const list = usePaged<Activity>(`/activities${qs({ view: "all", limit: 20, ...context })}`);
  return (
    <Panel
      title={title}
      actions={
        can("activity:write") && !adding ? (
          <Button onClick={() => setAdding(true)}>
            <CalendarClock size={14} /> Add
          </Button>
        ) : null
      }
    >
      {adding ? (
        <ActivityForm
          context={context}
          onCreated={() => {
            setAdding(false);
            void list.reload();
          }}
          onCancel={() => setAdding(false)}
        />
      ) : null}
      {list.loading && !list.items.length ? <Loading /> : null}
      {!list.loading && !list.items.length ? (
        <p className="muted" style={{ margin: 0, fontSize: 13 }}>
          No activities yet.
        </p>
      ) : null}
      <ul className={s.timeline} aria-label={title}>
        {list.items.map((a) => (
          <ActivityRow key={a.id} a={a} onChanged={() => void list.reload()} />
        ))}
      </ul>
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={() => void list.loadMore()} />
    </Panel>
  );
}
