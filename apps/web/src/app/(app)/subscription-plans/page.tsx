"use client";

import { useState } from "react";
import { apiPatch, apiPost } from "@/lib/api";
import { formatMoney } from "@/lib/format";
import { useSession } from "@/lib/session";
import { UNIT_LABEL, emptyItem, type IntervalUnit, type Plan, type RecurringItem } from "@/lib/subscriptions";
import { useResource } from "@/lib/use-resource";
import { useSubmit } from "@/lib/use-submit";
import {
  Actions,
  Alert,
  Badge,
  Button,
  Dialog,
  EmptyState,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  Textarea,
} from "@/components/ui";
import { numCell } from "@/components/billing/billing";
import { RecurringItemsEditor } from "@/components/billing/recurring";
import { CurrencySelect } from "@/components/geo/fields";
import ss from "@/components/sales/sales.module.css";

/** Subscription plans: the lines, currency, frequency and trial a subscription starts from. */
export default function PlansPage() {
  const { can, org } = useSession();
  const plans = useResource<Plan[]>("/subscription-plans");
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const { run, busy, error } = useSubmit();
  if (plans.loading && !plans.data) return <Loading />;
  if (plans.error || !plans.data) return <Alert>{plans.error?.message ?? "Could not load"}</Alert>;
  const manage = can("product:write");
  return (
    <>
      <PageHeader
        title="Subscription plans"
        description="What a subscription bills every period. Changing a plan does not change existing subscriptions."
        actions={
          manage ? (
            <Button variant="primary" onClick={() => setCreating(true)}>
              New plan
            </Button>
          ) : null
        }
      />
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      {error ? <Alert>{error}</Alert> : null}
      {!plans.data.length ? (
        <EmptyState title="No plans" body="Create a plan for each package you sell on a subscription." />
      ) : (
        <Table
          label="Plans"
          head={
            <tr>
              <th>Plan</th>
              <th>Frequency</th>
              <th style={{ textAlign: "right" }}>Per period, before tax</th>
              <th>Trial</th>
              <th>Subscriptions</th>
              <th />
            </tr>
          }
        >
          {plans.data.map((p) => (
            <tr key={p.id}>
              <td>
                <strong>{p.name}</strong> {p.status === "archived" ? <Badge>Archived</Badge> : null}
                {p.description ? <div className="muted">{p.description}</div> : null}
              </td>
              <td>{p.frequency_label}</td>
              <td style={numCell}>{formatMoney(p.amount_before_tax, p.currency)}</td>
              <td>{p.trial_days ? `${p.trial_days} days` : "—"}</td>
              <td>{p.live_subscriptions ?? 0}</td>
              <td>
                {manage ? (
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() =>
                      void run(() =>
                        apiPatch(`/subscription-plans/${p.id}`, {
                          status: p.status === "active" ? "archived" : "active",
                        }),
                      ).then((r) => {
                        if (!r) return;
                        setNotice(
                          p.status === "active"
                            ? `${p.name} archived: no new subscriptions.`
                            : `${p.name} is available again.`,
                        );
                        void plans.reload();
                      })
                    }
                  >
                    {p.status === "active" ? "Archive" : "Restore"}
                  </Button>
                ) : null}
              </td>
            </tr>
          ))}
        </Table>
      )}
      {creating ? (
        <PlanDialog
          currency={org?.default_currency ?? "INR"}
          onClose={() => setCreating(false)}
          onDone={(p) => {
            setCreating(false);
            setNotice(`Plan ${p.name} created.`);
            void plans.reload();
          }}
        />
      ) : null}
    </>
  );
}

function PlanDialog({
  currency,
  onClose,
  onDone,
}: {
  currency: string;
  onClose: () => void;
  onDone: (p: Plan) => void;
}) {
  const { run, busy, error, fieldErrors } = useSubmit();
  const [f, setF] = useState({
    name: "",
    description: "",
    currency,
    interval_unit: "month" as IntervalUnit,
    interval_count: "1",
    trial_days: "0",
  });
  const [items, setItems] = useState<RecurringItem[]>([emptyItem()]);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  return (
    <Dialog open title="New plan" onClose={onClose} wide>
      {error ? <Alert>{error}</Alert> : null}
      <div className={ss.builderGrid}>
        <Field label="Plan name" htmlFor="plan-name" error={fieldErrors.name}>
          <Input id="plan-name" value={f.name} onChange={(e) => set("name", e.target.value)} />
        </Field>
        <Field label="Currency" htmlFor="plan-currency" error={fieldErrors.currency}>
          <CurrencySelect id="plan-currency" value={f.currency} onChange={(v) => set("currency", v)} />
        </Field>
        <Field label="Every" htmlFor="plan-count" error={fieldErrors.interval_count}>
          <Input
            id="plan-count"
            inputMode="numeric"
            value={f.interval_count}
            onChange={(e) => set("interval_count", e.target.value.replace(/\D/g, ""))}
          />
        </Field>
        <Field label="Period" htmlFor="plan-unit">
          <Select
            id="plan-unit"
            value={f.interval_unit}
            onChange={(e) => set("interval_unit", e.target.value as IntervalUnit)}
          >
            {(Object.keys(UNIT_LABEL) as IntervalUnit[]).map((u) => (
              <option key={u} value={u}>
                {UNIT_LABEL[u]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Trial days" htmlFor="plan-trial" error={fieldErrors.trial_days}>
          <Input
            id="plan-trial"
            inputMode="numeric"
            value={f.trial_days}
            onChange={(e) => set("trial_days", e.target.value.replace(/\D/g, ""))}
          />
        </Field>
      </div>
      <RecurringItemsEditor items={items} onChange={setItems} errors={fieldErrors} idPrefix="plan" />
      <Field label="Description" htmlFor="plan-desc" hint="Optional">
        <Textarea id="plan-desc" value={f.description} onChange={(e) => set("description", e.target.value)} />
      </Field>
      <Actions>
        <Button
          variant="primary"
          disabled={busy}
          onClick={() =>
            void run(() =>
              apiPost<Plan>("/subscription-plans", {
                name: f.name.trim(),
                description: f.description.trim() || null,
                currency: f.currency,
                interval_unit: f.interval_unit,
                interval_count: Number(f.interval_count),
                trial_days: Number(f.trial_days || "0"),
                items: items.map((i) => ({ ...i, name: i.name.trim() })),
              }),
            ).then((p) => p && onDone(p))
          }
        >
          Create plan
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </Actions>
    </Dialog>
  );
}
