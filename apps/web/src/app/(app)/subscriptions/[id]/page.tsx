"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { apiPost, apiPut } from "@/lib/api";
import { formatDate, formatDateTime, formatMoney } from "@/lib/format";
import { useSession } from "@/lib/session";
import { EVENT_LABEL, type RecurringItem, type SubscriptionDetail } from "@/lib/subscriptions";
import { useResource } from "@/lib/use-resource";
import { useSubmit } from "@/lib/use-submit";
import {
  Actions,
  Alert,
  Button,
  Dialog,
  Field,
  Input,
  KeyValue,
  Loading,
  PageHeader,
  Panel,
  Select,
  Table,
} from "@/components/ui";
import { crmStyles as s } from "@/components/crm/common";
import { InvoiceStatusBadge, numCell } from "@/components/billing/billing";
import { RecurringItemsEditor, SubscriptionStatusBadge } from "@/components/billing/recurring";

const addDay = (d: string, n: number) => {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};

export default function SubscriptionPage() {
  const { id } = useParams<{ id: string }>();
  const { can } = useSession();
  const sub = useResource<SubscriptionDetail>(`/subscriptions/${id}`);
  const { run, busy, error } = useSubmit();
  const [notice, setNotice] = useState<string | null>(null);
  const [dialog, setDialog] = useState<null | "pause" | "cancel" | "items">(null);
  if (sub.loading && !sub.data) return <Loading />;
  if (sub.error || !sub.data) return <Alert>{sub.error?.message ?? "Could not load"}</Alert>;
  const x = sub.data;
  const write = can("invoice:write");
  const live = ["trialing", "active", "past_due", "paused"].includes(x.status);
  const act = (path: string, msg: string, body: unknown = {}) =>
    void run(() => apiPost<SubscriptionDetail>(`/subscriptions/${id}/${path}`, body)).then((r) => {
      if (!r) return;
      setNotice(msg);
      setDialog(null);
      void sub.reload();
    });
  const isSub = x.kind === "subscription";

  return (
    <>
      <PageHeader
        title={x.name}
        description={`${isSub ? "Subscription" : "Recurring invoice"} for ${x.company_name} · ${x.frequency_label}`}
        actions={
          write && live ? (
            <>
              {x.status !== "paused" && can("invoice:issue") ? (
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => act("bill-now", "Checked: any invoice due today has been raised.")}
                >
                  Bill now
                </Button>
              ) : null}
              <Button variant="ghost" onClick={() => setDialog("items")}>
                Change lines
              </Button>
              {x.status === "paused" ? (
                <Button disabled={busy} onClick={() => act("resume", "Resumed.")}>
                  Resume
                </Button>
              ) : x.status !== "trialing" ? (
                <Button variant="ghost" onClick={() => setDialog("pause")}>
                  Pause
                </Button>
              ) : null}
              {x.cancel_at_period_end ? (
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => act("undo-cancel", "The scheduled cancellation was withdrawn.")}
                >
                  Keep subscription
                </Button>
              ) : (
                <Button variant="danger" onClick={() => setDialog("cancel")}>
                  Cancel
                </Button>
              )}
            </>
          ) : null
        }
      />
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      {error ? <Alert>{error}</Alert> : null}
      {x.last_error ? (
        <Alert>
          The last invoice could not be raised: {x.last_error}. VEYRA Sales tries again on every run; fix the
          cause and use Bill now.
        </Alert>
      ) : null}
      {x.status === "past_due" ? (
        <Alert>
          Past due since {formatDate(x.past_due_since!)}. Payment requests go out{" "}
          {x.dunning_retry_days.join(", ")} days after the due date.
        </Alert>
      ) : null}

      <Panel
        title="Summary"
        actions={<SubscriptionStatusBadge status={x.status} cancelAtEnd={x.cancel_at_period_end} />}
      >
        <KeyValue
          items={[
            [
              "Customer",
              <Link key="c" href={`/companies/${x.company_id}`}>
                {x.company_name}
              </Link>,
            ],
            ...(x.plan_name ? [["Plan", x.plan_name] as [string, React.ReactNode]] : []),
            ["Per period, before tax", formatMoney(x.amount_before_tax, x.currency)],
            ["Started", formatDate(x.start_date)],
            ...(x.trial_end
              ? [["Trial", `until ${formatDate(addDay(x.trial_end, -1))}`] as [string, React.ReactNode]]
              : []),
            [
              "Current period",
              x.current_period_start && x.current_period_end
                ? `${formatDate(x.current_period_start)} – ${formatDate(addDay(x.current_period_end, -1))}`
                : "Not billed yet",
            ],
            [
              "Next invoice",
              x.next_billing_date && x.status !== "paused"
                ? formatDate(x.next_billing_date)
                : x.resume_on
                  ? `Resumes ${formatDate(x.resume_on)}`
                  : "—",
            ],
            ...(isSub
              ? ([
                  [
                    "Term",
                    x.term_end
                      ? `until ${formatDate(addDay(x.term_end, -1))}, then ${x.auto_renew ? "renews" : "expires"}`
                      : "Until cancelled",
                  ],
                  ["Renewals", String(x.renewals)],
                ] as [string, React.ReactNode][])
              : ([
                  [
                    "Ends",
                    [
                      x.end_date ? `on ${formatDate(x.end_date)}` : null,
                      x.max_occurrences ? `after ${x.max_occurrences} invoices` : null,
                    ]
                      .filter(Boolean)
                      .join(", ") || "When cancelled",
                  ],
                  ["Invoices raised", String(x.occurrences)],
                ] as [string, React.ReactNode][])),
            [
              "New invoices",
              x.auto_issue ? (x.auto_email ? "Issued and emailed" : "Issued") : "Drafts for review",
            ],
          ]}
        />
        <p className="muted" style={{ fontSize: 13 }}>
          Lines:{" "}
          {x.items
            .map((i) => `${i.quantity} × ${i.name} at ${formatMoney(i.unit_price, x.currency)}`)
            .join("; ")}
          {x.pending_items
            ? ` · From the next period: ${x.pending_items.map((i) => `${i.quantity} × ${i.name}`).join("; ")}`
            : ""}
        </p>
      </Panel>

      {x.upcoming.length ? (
        <Panel title="Upcoming invoices">
          <ul aria-label="Upcoming invoices" style={{ margin: 0, paddingLeft: 18 }}>
            {x.upcoming.map((u) => (
              <li key={u.period_start}>
                {formatDate(u.period_start)}: {u.label}
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}

      <Panel title="Billing history">
        {x.invoices.length ? (
          <Table
            label="Subscription invoices"
            head={
              <tr>
                <th>Invoice</th>
                <th>Period</th>
                <th>Due</th>
                <th style={{ textAlign: "right" }}>Total</th>
                <th style={{ textAlign: "right" }}>Balance</th>
                <th>Status</th>
              </tr>
            }
          >
            {x.invoices.map((i) => (
              <tr key={i.invoice_id}>
                <td>
                  <Link href={`/invoices/${i.invoice_id}`} className={s.cellMain}>
                    {i.number ?? "Draft"}
                  </Link>
                  {i.kind === "proration" ? <span className={s.cellSub}>Proration</span> : null}
                </td>
                <td>
                  {formatDate(i.period_start)} – {formatDate(addDay(i.period_end, -1))}
                </td>
                <td>{formatDate(i.due_date)}</td>
                <td style={numCell}>{formatMoney(i.grand_total, i.currency)}</td>
                <td style={numCell}>{formatMoney(i.balance_due, i.currency)}</td>
                <td>
                  <InvoiceStatusBadge status={i.is_overdue ? "overdue" : (i.status as "issued")} />
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          <p className="muted">
            No invoices yet. The first one is raised on{" "}
            {x.next_billing_date ? formatDate(x.next_billing_date) : "—"}.
          </p>
        )}
      </Panel>

      <Panel title="History">
        <ul
          aria-label="Subscription history"
          style={{ margin: 0, paddingLeft: 18, fontSize: 14, lineHeight: 1.6 }}
        >
          {x.events.map((e) => (
            <li key={e.id}>
              <strong>{EVENT_LABEL[e.event] ?? e.event}</strong>
              {e.note ? `: ${e.note}` : ""}{" "}
              <span className="muted">
                · {e.actor_name} · {formatDateTime(e.occurred_at)}
              </span>
            </li>
          ))}
        </ul>
      </Panel>

      {dialog === "pause" ? (
        <PauseDialog
          open
          busy={busy}
          onClose={() => setDialog(null)}
          onPause={(resume_on) => act("pause", "Paused.", { resume_on })}
        />
      ) : null}
      {/* Mounted only when open, so its defaults follow the subscription as it is now. */}
      {dialog === "cancel" ? (
        <CancelDialog
          open
          busy={busy}
          canAtEnd={isSub && x.status !== "trialing" && !!x.current_period_end}
          periodEnd={x.current_period_end}
          onClose={() => setDialog(null)}
          onCancel={(at_period_end, reason) =>
            act("cancel", at_period_end ? "It cancels at the end of the current period." : "Cancelled.", {
              at_period_end,
              reason: reason || null,
            })
          }
        />
      ) : null}
      {dialog === "items" ? (
        <ItemsDialog
          sub={x}
          onClose={() => setDialog(null)}
          onDone={(msg) => {
            setNotice(msg);
            setDialog(null);
            void sub.reload();
          }}
        />
      ) : null}
    </>
  );
}

function PauseDialog({
  open,
  busy,
  onClose,
  onPause,
}: {
  open: boolean;
  busy: boolean;
  onClose: () => void;
  onPause: (resumeOn: string | null) => void;
}) {
  const [resumeOn, setResumeOn] = useState("");
  return (
    <Dialog open={open} title="Pause billing" onClose={onClose}>
      <p style={{ marginTop: 0 }}>
        No invoices are raised while paused. Periods during the pause are not billed.
      </p>
      <Field label="Resume automatically on" htmlFor="pause-resume" hint="Optional">
        <Input id="pause-resume" type="date" value={resumeOn} onChange={(e) => setResumeOn(e.target.value)} />
      </Field>
      <Actions>
        <Button variant="primary" disabled={busy} onClick={() => onPause(resumeOn || null)}>
          Pause
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Back
        </Button>
      </Actions>
    </Dialog>
  );
}

function CancelDialog({
  open,
  busy,
  canAtEnd,
  periodEnd,
  onClose,
  onCancel,
}: {
  open: boolean;
  busy: boolean;
  canAtEnd: boolean;
  periodEnd: string | null;
  onClose: () => void;
  onCancel: (atPeriodEnd: boolean, reason: string) => void;
}) {
  const [when, setWhen] = useState<"end" | "now">(canAtEnd ? "end" : "now");
  const [reason, setReason] = useState("");
  return (
    <Dialog open={open} title="Cancel" onClose={onClose}>
      {canAtEnd ? (
        <Field label="When" htmlFor="cancel-when">
          <Select id="cancel-when" value={when} onChange={(e) => setWhen(e.target.value as "end" | "now")}>
            <option value="end">
              At the end of the current period{periodEnd ? ` (${formatDate(periodEnd)})` : ""}
            </option>
            <option value="now">Now</option>
          </Select>
        </Field>
      ) : null}
      <p className="muted" style={{ fontSize: 13 }}>
        Invoices already raised stay as they are. To give money back for unused time, raise a credit note.
      </p>
      <Field label="Reason" htmlFor="cancel-reason" hint="Optional">
        <Input id="cancel-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
      <Actions>
        <Button variant="danger" disabled={busy} onClick={() => onCancel(canAtEnd && when === "end", reason)}>
          Confirm cancellation
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Back
        </Button>
      </Actions>
    </Dialog>
  );
}

function ItemsDialog({
  sub,
  onClose,
  onDone,
}: {
  sub: SubscriptionDetail;
  onClose: () => void;
  onDone: (msg: string) => void;
}) {
  const { run, busy, error, fieldErrors } = useSubmit();
  const [items, setItems] = useState<RecurringItem[]>(sub.pending_items ?? sub.items);
  const inPeriod =
    sub.kind === "subscription" && !!sub.current_period_end && ["active", "past_due"].includes(sub.status);
  const [proration, setProration] = useState<"now" | "next_period">(inPeriod ? "now" : "next_period");
  return (
    <Dialog open title="Change lines" onClose={onClose} wide>
      {error ? <Alert>{error}</Alert> : null}
      <RecurringItemsEditor items={items} onChange={setItems} errors={fieldErrors} idPrefix="chg" />
      {inPeriod ? (
        <Field label="When" htmlFor="chg-when">
          <Select
            id="chg-when"
            value={proration}
            onChange={(e) => setProration(e.target.value as "now" | "next_period")}
          >
            <option value="now">Now: invoice any increase for the rest of this period</option>
            <option value="next_period">From the next period</option>
          </Select>
        </Field>
      ) : (
        <p className="muted">The next invoice uses the new lines.</p>
      )}
      <Actions>
        <Button
          variant="primary"
          disabled={busy}
          onClick={() =>
            void run(() =>
              apiPut<SubscriptionDetail & { proration_invoice_id: string | null }>(
                `/subscriptions/${sub.id}/items`,
                {
                  items: items.map((i) => ({ ...i, name: i.name.trim() })),
                  proration,
                },
              ),
            ).then(
              (r) =>
                r &&
                onDone(
                  r.proration_invoice_id
                    ? "Lines changed. The increase for the rest of this period was invoiced."
                    : proration === "now" && inPeriod
                      ? "Lines changed. Nothing to invoice now: decreases apply without a refund."
                      : "Lines changed from the next period.",
                ),
            )
          }
        >
          Save lines
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Back
        </Button>
      </Actions>
    </Dialog>
  );
}
