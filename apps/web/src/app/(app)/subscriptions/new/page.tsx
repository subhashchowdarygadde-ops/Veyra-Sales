"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { apiPost } from "@/lib/api";
import { formatMoney } from "@/lib/format";
import { useSession } from "@/lib/session";
import {
  UNIT_LABEL,
  emptyItem,
  type IntervalUnit,
  type Plan,
  type RecurringItem,
  type SubscriptionDetail,
  type SubscriptionKind,
} from "@/lib/subscriptions";
import { useResource } from "@/lib/use-resource";
import { useSubmit } from "@/lib/use-submit";
import {
  Actions,
  Alert,
  Button,
  Field,
  Input,
  Loading,
  PageHeader,
  Panel,
  Select,
  Textarea,
} from "@/components/ui";
import { RecordPicker } from "@/components/crm/common";
import { CurrencySelect } from "@/components/geo/fields";
import { RecurringItemsEditor } from "@/components/billing/recurring";
import ss from "@/components/sales/sales.module.css";

export default function NewSubscriptionPage() {
  return (
    <Suspense fallback={<Loading />}>
      <NewSubscription />
    </Suspense>
  );
}

function NewSubscription() {
  const router = useRouter();
  const params = useSearchParams();
  const { org } = useSession();
  const kind: SubscriptionKind = params.get("kind") === "schedule" ? "schedule" : "subscription";
  const plans = useResource<Plan[]>(kind === "subscription" ? "/subscription-plans?status=active" : null);
  const { run, busy, error, fieldErrors } = useSubmit();
  const [company, setCompany] = useState<{ id: string; label: string } | null>(null);
  const [planId, setPlanId] = useState("");
  const [f, setF] = useState({
    name: "",
    currency: org?.default_currency ?? "INR",
    interval_unit: "month" as IntervalUnit,
    interval_count: "1",
    // Empty = today in the organization's timezone (decided by the server, not this browser's clock).
    start_date: "",
    end_date: "",
    max_occurrences: "",
    trial_days: "",
    term_periods: "",
    auto_renew: true,
    auto_issue: true,
    auto_email: false,
    payment_terms_days: "",
    dunning_retry_days: "1, 3, 7",
    dunning_final_action: "none" as "none" | "pause" | "cancel",
    notes: "",
  });
  const [items, setItems] = useState<RecurringItem[]>([emptyItem()]);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const plan = plans.data?.find((p) => p.id === planId) ?? null;
  const num = (v: string) => (v.trim() === "" ? undefined : Number(v));

  const submit = () =>
    run(() =>
      apiPost<SubscriptionDetail>("/subscriptions", {
        kind,
        name: f.name.trim() || undefined,
        company_id: company?.id,
        ...(plan
          ? { plan_id: plan.id }
          : {
              currency: f.currency,
              interval_unit: f.interval_unit,
              interval_count: Number(f.interval_count),
              items: items.map((i) => ({ ...i, name: i.name.trim() })),
            }),
        start_date: f.start_date || undefined,
        ...(kind === "schedule"
          ? { end_date: f.end_date || null, max_occurrences: num(f.max_occurrences) ?? null }
          : {
              ...(f.trial_days.trim() !== "" ? { trial_days: Number(f.trial_days) } : {}),
              term_periods: num(f.term_periods) ?? null,
              auto_renew: f.auto_renew,
              dunning_retry_days: f.dunning_retry_days
                .split(/[,\s]+/)
                .filter(Boolean)
                .map(Number),
              dunning_final_action: f.dunning_final_action,
            }),
        auto_issue: f.auto_issue,
        auto_email: f.auto_issue && f.auto_email,
        payment_terms_days: num(f.payment_terms_days) ?? null,
        notes: f.notes.trim() || null,
      }),
    ).then((r) => r && router.push(`/subscriptions/${r.id}`));

  return (
    <>
      <PageHeader
        title={kind === "subscription" ? "New subscription" : "New recurring invoice"}
        description={
          kind === "subscription"
            ? "A customer on a plan: an invoice every period, with an optional trial and term, and payment follow-up."
            : "The same invoice every period, until an end date or a number of invoices."
        }
      />
      {error ? <Alert>{error}</Alert> : null}
      <Panel title="Customer and billing">
        <div className={ss.builderGrid}>
          <Field label="Customer" htmlFor="sub-company" error={fieldErrors.company_id}>
            <RecordPicker
              id="sub-company"
              endpoint="/companies"
              value={company}
              onChange={setCompany}
              labelOf={(r) => String(r.name)}
              placeholder="Search customers"
            />
          </Field>
          {kind === "subscription" ? (
            <Field
              label="Plan"
              htmlFor="sub-plan"
              error={fieldErrors.plan_id}
              hint="Or leave empty and enter the lines below"
            >
              <Select id="sub-plan" value={planId} onChange={(e) => setPlanId(e.target.value)}>
                <option value="">No plan: own lines</option>
                {(plans.data ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {p.frequency_label} · {formatMoney(p.amount_before_tax, p.currency)}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          <Field
            label="Name"
            htmlFor="sub-name"
            error={fieldErrors.name}
            hint="Shown on the list; defaults to the plan's name"
          >
            <Input id="sub-name" value={f.name} onChange={(e) => set("name", e.target.value)} />
          </Field>
          <Field label="Start date" htmlFor="sub-start" error={fieldErrors.start_date} hint="Empty: today">
            <Input
              id="sub-start"
              type="date"
              value={f.start_date}
              onChange={(e) => set("start_date", e.target.value)}
            />
          </Field>
        </div>
      </Panel>

      {plan ? (
        <Panel title="Plan">
          <p style={{ margin: 0 }}>
            {plan.items.map((i) => `${i.quantity} × ${i.name}`).join(", ")} · {plan.frequency_label} ·{" "}
            {formatMoney(plan.amount_before_tax, plan.currency)} before tax
            {plan.trial_days ? ` · ${plan.trial_days}-day trial` : ""}
          </p>
        </Panel>
      ) : (
        <Panel title="Lines and frequency">
          <div className={ss.builderGrid}>
            <Field label="Currency" htmlFor="sub-currency" error={fieldErrors.currency}>
              <CurrencySelect id="sub-currency" value={f.currency} onChange={(v) => set("currency", v)} />
            </Field>
            <Field label="Every" htmlFor="sub-count" error={fieldErrors.interval_count}>
              <Input
                id="sub-count"
                inputMode="numeric"
                value={f.interval_count}
                onChange={(e) => set("interval_count", e.target.value.replace(/\D/g, ""))}
              />
            </Field>
            <Field label="Period" htmlFor="sub-unit" error={fieldErrors.interval_unit}>
              <Select
                id="sub-unit"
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
          </div>
          <RecurringItemsEditor items={items} onChange={setItems} errors={fieldErrors} idPrefix="sub" />
        </Panel>
      )}

      <Panel title={kind === "subscription" ? "Contract" : "Ends"}>
        <div className={ss.builderGrid}>
          {kind === "schedule" ? (
            <>
              <Field
                label="Last invoice on or before"
                htmlFor="sub-end"
                error={fieldErrors.end_date}
                hint="Optional"
              >
                <Input
                  id="sub-end"
                  type="date"
                  value={f.end_date}
                  onChange={(e) => set("end_date", e.target.value)}
                />
              </Field>
              <Field
                label="Number of invoices"
                htmlFor="sub-max"
                error={fieldErrors.max_occurrences}
                hint="Optional"
              >
                <Input
                  id="sub-max"
                  inputMode="numeric"
                  value={f.max_occurrences}
                  onChange={(e) => set("max_occurrences", e.target.value.replace(/\D/g, ""))}
                />
              </Field>
            </>
          ) : (
            <>
              <Field
                label="Trial days"
                htmlFor="sub-trial"
                error={fieldErrors.trial_days}
                hint={plan ? `Plan: ${plan.trial_days}` : "0 for none"}
              >
                <Input
                  id="sub-trial"
                  inputMode="numeric"
                  value={f.trial_days}
                  onChange={(e) => set("trial_days", e.target.value.replace(/\D/g, ""))}
                />
              </Field>
              <Field
                label="Term (periods)"
                htmlFor="sub-term"
                error={fieldErrors.term_periods}
                hint="Empty: runs until cancelled"
              >
                <Input
                  id="sub-term"
                  inputMode="numeric"
                  value={f.term_periods}
                  onChange={(e) => set("term_periods", e.target.value.replace(/\D/g, ""))}
                />
              </Field>
              <Field label="At the end of the term" htmlFor="sub-renew">
                <Select
                  id="sub-renew"
                  value={f.auto_renew ? "renew" : "expire"}
                  onChange={(e) => set("auto_renew", e.target.value === "renew")}
                >
                  <option value="renew">Renew for another term</option>
                  <option value="expire">Expire</option>
                </Select>
              </Field>
            </>
          )}
        </div>
      </Panel>

      <Panel title="Invoices and payment follow-up">
        <div className={ss.builderGrid}>
          <Field label="New invoices" htmlFor="sub-issue">
            <Select
              id="sub-issue"
              value={f.auto_issue ? "issue" : "draft"}
              onChange={(e) => set("auto_issue", e.target.value === "issue")}
            >
              <option value="issue">Issue automatically</option>
              <option value="draft">Keep as drafts for review</option>
            </Select>
          </Field>
          <Field label="Email invoices to the customer" htmlFor="sub-email" error={fieldErrors.auto_email}>
            <Select
              id="sub-email"
              value={f.auto_email && f.auto_issue ? "yes" : "no"}
              disabled={!f.auto_issue}
              onChange={(e) => set("auto_email", e.target.value === "yes")}
            >
              <option value="no">No</option>
              <option value="yes">Yes, to the billing contact</option>
            </Select>
          </Field>
          <Field
            label="Payment terms (days)"
            htmlFor="sub-terms"
            error={fieldErrors.payment_terms_days}
            hint="Empty: billing settings default"
          >
            <Input
              id="sub-terms"
              inputMode="numeric"
              value={f.payment_terms_days}
              onChange={(e) => set("payment_terms_days", e.target.value.replace(/\D/g, ""))}
            />
          </Field>
          {kind === "subscription" ? (
            <>
              <Field
                label="Payment requests, days after due"
                htmlFor="sub-dunning"
                error={fieldErrors.dunning_retry_days}
                hint="Emails with a Pay link, e.g. 1, 3, 7"
              >
                <Input
                  id="sub-dunning"
                  value={f.dunning_retry_days}
                  onChange={(e) => set("dunning_retry_days", e.target.value)}
                />
              </Field>
              <Field label="If still unpaid a week after the last request" htmlFor="sub-final">
                <Select
                  id="sub-final"
                  value={f.dunning_final_action}
                  onChange={(e) => set("dunning_final_action", e.target.value as "none" | "pause" | "cancel")}
                >
                  <option value="none">Keep it past due</option>
                  <option value="pause">Pause the subscription</option>
                  <option value="cancel">Cancel the subscription</option>
                </Select>
              </Field>
            </>
          ) : null}
        </div>
        <Field label="Internal notes" htmlFor="sub-notes">
          <Textarea id="sub-notes" value={f.notes} onChange={(e) => set("notes", e.target.value)} />
        </Field>
      </Panel>
      <Actions>
        <Button variant="primary" disabled={busy || !company} onClick={() => void submit()}>
          {busy ? "Saving…" : kind === "subscription" ? "Create subscription" : "Create recurring invoice"}
        </Button>
        <Button variant="ghost" onClick={() => router.back()}>
          Cancel
        </Button>
      </Actions>
    </>
  );
}
