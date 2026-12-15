"use client";

import { useEffect, useState } from "react";
import { apiPatch } from "@/lib/api";
import type { BillingSettings } from "@/lib/billing";
import { NUMBER_PATTERN_HINT, previewNumber } from "@/lib/sales";
import { useSession } from "@/lib/session";
import { useResource } from "@/lib/use-resource";
import { useSubmit } from "@/lib/use-submit";
import { Alert, Button, Field, Input, Loading, PageHeader, Panel, Select, Textarea } from "@/components/ui";

const PAYMENT_HINT: Record<string, string> = {
  IN: "Bank account, IFSC and UPI ID",
  AE: "Bank account and IBAN",
  GB: "Account name, sort code and account number",
  US: "Bank account, routing number, or payment link",
};

const grid = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "0 16px" };

/**
 * Invoice numbering, payment terms, branding on PDFs, late-fee terms and automatic payment
 * reminders. Country rules (number length, rounding default, amount in words) come from the
 * organization's country pack.
 */
export default function BillingSettingsPage() {
  const { can, org, pack } = useSession();
  const settings = useResource<BillingSettings>("/settings/billing");
  const { run, busy, error, fieldErrors } = useSubmit();
  const [f, setF] = useState<BillingSettings | null>(null);
  const [offsets, setOffsets] = useState("");
  const [saved, setSaved] = useState(false);
  const [logoError, setLogoError] = useState<string | null>(null);
  useEffect(() => {
    if (!settings.data) return;
    setF(settings.data);
    setOffsets(settings.data.reminder_offsets.join(", "));
  }, [settings.data]);
  if (!f) return settings.error ? <Alert>{settings.error.message}</Alert> : <Loading />;
  const manage = can("billing_settings:manage");
  const set = <K extends keyof BillingSettings>(k: K, v: BillingSettings[K]) => {
    setSaved(false);
    setF({ ...f, [k]: v });
  };

  function pickLogo(file: File | undefined) {
    setLogoError(null);
    if (!file) return;
    if (!["image/png", "image/jpeg"].includes(file.type)) return setLogoError("Choose a PNG or JPEG image.");
    if (file.size > 200 * 1024) return setLogoError("The logo must be under 200 KB.");
    const reader = new FileReader();
    reader.onload = () => set("logo_data_url", String(reader.result));
    reader.readAsDataURL(file);
  }

  const parsedOffsets = offsets
    .split(/[,\s]+/)
    .filter(Boolean)
    .map((x) => Number.parseInt(x, 10));
  const offsetsValid = parsedOffsets.every((n) => Number.isInteger(n) && n >= -30 && n <= 365);
  const fyStartMonth = org?.fy_start_month ?? pack.fyStartMonth;
  const sample = previewNumber({
    pattern: f.number_pattern,
    prefix: f.invoice_prefix,
    fyStartMonth,
    maxLength: f.number_max_length,
  });
  const monthName = new Intl.DateTimeFormat("en", { month: "long" }).format(new Date(2026, fyStartMonth - 1, 1));
  const currency = org?.default_currency ?? "INR";

  async function save() {
    if (!f) return;
    const body = {
      invoice_prefix: f.invoice_prefix,
      credit_note_prefix: f.credit_note_prefix,
      receipt_prefix: f.receipt_prefix,
      invoice_start_number: f.invoice_start_number,
      number_reset: f.number_reset,
      payment_terms_days: f.payment_terms_days,
      default_terms: f.default_terms?.trim() || null,
      default_notes: f.default_notes?.trim() || null,
      payment_instructions: f.payment_instructions?.trim() || null,
      footer_text: f.footer_text?.trim() || null,
      accent_color: f.accent_color,
      logo_data_url: f.logo_data_url,
      round_off_to_whole: f.round_off_to_whole,
      number_pattern: f.number_pattern,
      show_amount_in_words: f.show_amount_in_words,
      late_fee_type: f.late_fee_type,
      late_fee_value: f.late_fee_type === "none" ? null : f.late_fee_value,
      late_fee_period_days: f.late_fee_type === "percent" ? f.late_fee_period_days : null,
      reminders_enabled: f.reminders_enabled,
      reminder_offsets: parsedOffsets,
    };
    const r = await run(() => apiPatch<BillingSettings>("/settings/billing", body));
    if (r) {
      setF(r);
      setOffsets(r.reminder_offsets.join(", "));
      setSaved(true);
    }
  }

  return (
    <>
      <PageHeader
        title="Billing settings"
        description="Numbering, payment terms, what appears on invoice PDFs, and payment reminders."
      />
      {error ? <Alert>{error}</Alert> : null}
      {saved ? <Alert tone="success">Settings saved.</Alert> : null}
      <Panel title="Numbering">
        <div style={grid}>
          <Field
            label="Invoice prefix"
            htmlFor="b-ip"
            error={fieldErrors.invoice_prefix}
          >
            <Input
              id="b-ip"
              value={f.invoice_prefix}
              disabled={!manage}
              onChange={(e) => set("invoice_prefix", e.target.value.toUpperCase())}
            />
          </Field>
          <Field
            label="Number pattern"
            htmlFor="b-pattern"
            hint={
              sample.ok
                ? `Next invoice looks like ${sample.number} (at most ${f.number_max_length} characters)`
                : NUMBER_PATTERN_HINT
            }
            error={fieldErrors.number_pattern ?? (sample.ok ? undefined : sample.reason)}
          >
            <Input
              id="b-pattern"
              value={f.number_pattern}
              disabled={!manage}
              onChange={(e) => set("number_pattern", e.target.value.toUpperCase())}
            />
          </Field>
          <Field label="Credit note prefix" htmlFor="b-cp" error={fieldErrors.credit_note_prefix}>
            <Input
              id="b-cp"
              value={f.credit_note_prefix}
              disabled={!manage}
              onChange={(e) => set("credit_note_prefix", e.target.value.toUpperCase())}
            />
          </Field>
          <Field label="Receipt prefix" htmlFor="b-rp" error={fieldErrors.receipt_prefix}>
            <Input
              id="b-rp"
              value={f.receipt_prefix}
              disabled={!manage}
              onChange={(e) => set("receipt_prefix", e.target.value.toUpperCase())}
            />
          </Field>
          <Field
            label="First invoice number"
            htmlFor="b-start"
            hint="Use when moving from another system mid-year"
            error={fieldErrors.invoice_start_number}
          >
            <Input
              id="b-start"
              type="number"
              min={1}
              value={f.invoice_start_number}
              disabled={!manage}
              onChange={(e) => set("invoice_start_number", Number.parseInt(e.target.value || "1", 10))}
            />
          </Field>
          <Field label="Restart numbering" htmlFor="b-reset">
            <Select
              id="b-reset"
              value={f.number_reset}
              disabled={!manage}
              onChange={(e) => set("number_reset", e.target.value as BillingSettings["number_reset"])}
            >
              <option value="financial_year">Every financial year ({monthName})</option>
              <option value="never">Never (one continuous series)</option>
            </Select>
          </Field>
        </div>
      </Panel>
      <Panel title="Invoices">
        <div style={grid}>
          <Field label="Payment terms (days)" htmlFor="b-terms-days" error={fieldErrors.payment_terms_days}>
            <Input
              id="b-terms-days"
              type="number"
              min={0}
              max={365}
              value={f.payment_terms_days}
              disabled={!manage}
              onChange={(e) => set("payment_terms_days", Number.parseInt(e.target.value || "0", 10))}
            />
          </Field>
          <Field label="Round off totals" htmlFor="b-round">
            <Select
              id="b-round"
              value={f.round_off_to_whole ? "yes" : "no"}
              disabled={!manage}
              onChange={(e) => set("round_off_to_whole", e.target.value === "yes")}
            >
              <option value="yes">To the nearest whole {currency}</option>
              <option value="no">No rounding</option>
            </Select>
          </Field>
          <Field label="Amount in words" htmlFor="b-words">
            <Select
              id="b-words"
              value={f.show_amount_in_words ? "yes" : "no"}
              disabled={!manage}
              onChange={(e) => set("show_amount_in_words", e.target.value === "yes")}
            >
              <option value="yes">Print the total in words</option>
              <option value="no">Do not print</option>
            </Select>
          </Field>
        </div>
        <Field label="Default terms and conditions" htmlFor="b-terms">
          <Textarea
            id="b-terms"
            rows={4}
            value={f.default_terms ?? ""}
            disabled={!manage}
            onChange={(e) => set("default_terms", e.target.value)}
          />
        </Field>
        <Field label="Default notes to the customer" htmlFor="b-notes">
          <Textarea
            id="b-notes"
            rows={2}
            value={f.default_notes ?? ""}
            disabled={!manage}
            onChange={(e) => set("default_notes", e.target.value)}
          />
        </Field>
        <Field
          label="How to pay"
          htmlFor="b-pay"
          hint={`${PAYMENT_HINT[pack.country] ?? "Bank account and payment details"}, printed on every invoice and shown on the customer link`}
        >
          <Textarea
            id="b-pay"
            rows={4}
            value={f.payment_instructions ?? ""}
            disabled={!manage}
            onChange={(e) => set("payment_instructions", e.target.value)}
          />
        </Field>
      </Panel>
      <Panel title="Branding on PDFs">
        <div style={grid}>
          <Field
            label="Logo"
            htmlFor="b-logo"
            hint="PNG or JPEG, under 200 KB"
            error={logoError ?? fieldErrors.logo_data_url}
          >
            <Input
              id="b-logo"
              type="file"
              accept="image/png,image/jpeg"
              disabled={!manage}
              onChange={(e) => pickLogo(e.target.files?.[0])}
            />
          </Field>
          <Field label="Accent colour" htmlFor="b-color" error={fieldErrors.accent_color}>
            <div style={{ display: "flex", gap: 8 }}>
              <input
                type="color"
                aria-label="Pick accent colour"
                value={f.accent_color}
                disabled={!manage}
                onChange={(e) => set("accent_color", e.target.value.toUpperCase())}
                style={{ width: 44, height: 36, padding: 0, border: "none", background: "none" }}
              />
              <Input
                id="b-color"
                value={f.accent_color}
                disabled={!manage}
                onChange={(e) => set("accent_color", e.target.value)}
              />
            </div>
          </Field>
        </div>
        {f.logo_data_url ? (
          <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 12 }}>
            <img src={f.logo_data_url} alt="Current logo" style={{ maxHeight: 48, maxWidth: 180 }} />
            {manage ? (
              <Button variant="ghost" onClick={() => set("logo_data_url", null)}>
                Remove logo
              </Button>
            ) : null}
          </div>
        ) : null}
        <Field label="Footer" htmlFor="b-footer" hint="For example your CIN or registered office">
          <Input
            id="b-footer"
            value={f.footer_text ?? ""}
            disabled={!manage}
            onChange={(e) => set("footer_text", e.target.value)}
          />
        </Field>
      </Panel>
      <Panel title="Late payment">
        <div style={grid}>
          <Field label="Late fee terms" htmlFor="b-late" error={fieldErrors.late_fee_type}>
            <Select
              id="b-late"
              value={f.late_fee_type}
              disabled={!manage}
              onChange={(e) => set("late_fee_type", e.target.value as BillingSettings["late_fee_type"])}
            >
              <option value="none">None</option>
              <option value="percent">Interest, percent per period</option>
              <option value="fixed">Fixed fee</option>
            </Select>
          </Field>
          {f.late_fee_type !== "none" ? (
            <Field
              label={f.late_fee_type === "percent" ? "Rate (%)" : `Fee (${currency})`}
              htmlFor="b-late-value"
              error={fieldErrors.late_fee_value}
            >
              <Input
                id="b-late-value"
                inputMode="decimal"
                value={f.late_fee_value ?? ""}
                disabled={!manage}
                onChange={(e) => set("late_fee_value", e.target.value)}
              />
            </Field>
          ) : null}
          {f.late_fee_type === "percent" ? (
            <Field
              label="Per (days)"
              htmlFor="b-late-days"
              hint="30 for monthly, 365 for yearly"
              error={fieldErrors.late_fee_period_days}
            >
              <Input
                id="b-late-days"
                type="number"
                min={1}
                max={365}
                value={f.late_fee_period_days ?? ""}
                disabled={!manage}
                onChange={(e) =>
                  set("late_fee_period_days", e.target.value ? Number.parseInt(e.target.value, 10) : null)
                }
              />
            </Field>
          ) : null}
        </div>
        <p className="muted" style={{ fontSize: 13, margin: 0 }}>
          The terms are printed on invoices issued from now on and repeated in reminders. VEYRA Sales never
          adds the fee to an invoice by itself. Check what your country allows before charging it.
        </p>
      </Panel>
      <Panel title="Payment reminders">
        <div style={grid}>
          <Field label="Automatic reminders" htmlFor="b-rem">
            <Select
              id="b-rem"
              value={f.reminders_enabled ? "yes" : "no"}
              disabled={!manage}
              onChange={(e) => set("reminders_enabled", e.target.value === "yes")}
            >
              <option value="yes">Email customers about unpaid invoices</option>
              <option value="no">Turned off</option>
            </Select>
          </Field>
          <Field
            label="When to remind (days from due date)"
            htmlFor="b-offsets"
            hint="Negative is before the due date. Example: -3, 1, 7, 15, 30"
            error={offsetsValid ? fieldErrors.reminder_offsets : "Use whole numbers from -30 to 365"}
          >
            <Input
              id="b-offsets"
              value={offsets}
              disabled={!manage}
              onChange={(e) => setOffsets(e.target.value)}
            />
          </Field>
        </div>
        <p className="muted" style={{ fontSize: 13, margin: 0 }}>
          Reminders go once a day to the invoice&apos;s billing contact, at most one per invoice per day, and
          never twice for the same step. Each includes a link to view and download the invoice.
        </p>
      </Panel>
      {manage ? (
        <Button variant="primary" loading={busy} disabled={!offsetsValid} onClick={() => void save()}>
          Save settings
        </Button>
      ) : null}
    </>
  );
}
