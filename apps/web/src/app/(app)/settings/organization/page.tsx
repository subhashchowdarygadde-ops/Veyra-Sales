"use client";

import { useEffect, useState, type FormEvent } from "react";
import { apiPatch } from "@/lib/api";
import { en } from "@/i18n/en";
import { getCountryPack } from "@veyra-sales/country-packs";
import { CountrySelect, CurrencySelect } from "@/components/geo/fields";
import { useSession } from "@/lib/session";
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
  Row,
  Section,
  Select,
} from "@/components/ui";

interface Org {
  slug: string;
  legal_name: string;
  display_name: string;
  country: string;
  timezone: string;
  locale: string;
  default_currency: string;
  fy_start_month: number;
  tax_regime: "in_gst" | "vat" | "us_sales_tax" | "none";
}

const MONTHS = Array.from({ length: 12 }, (_, i) =>
  new Intl.DateTimeFormat("en", { month: "long" }).format(new Date(2026, i, 1)),
);
const REGIME_LABEL: Record<Org["tax_regime"], string> = en.regime;

export default function OrganizationSettingsPage() {
  const { can, refresh } = useSession();
  const { data, error: loadError, loading } = useResource<Org>("/organization");
  const [form, setForm] = useState<Org | null>(null);
  const [saved, setSaved] = useState(false);
  const { busy, error, fieldErrors, run } = useSubmit();
  const editable = can("org:manage");

  useEffect(() => setForm(data), [data]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    setSaved(false);
    const patch = {
      legal_name: form.legal_name,
      display_name: form.display_name,
      country: form.country,
      timezone: form.timezone,
      locale: form.locale,
      default_currency: form.default_currency,
      fy_start_month: form.fy_start_month,
      tax_regime: form.tax_regime,
    };
    const ok = await run(() => apiPatch<Org>("/organization", patch));
    if (ok) {
      setSaved(true);
      await refresh();
    }
  }

  if (loading || !form) return loadError ? <Alert>{loadError.message}</Alert> : <Loading />;
  const set = (k: keyof Org) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm({ ...form, [k]: k === "fy_start_month" ? Number(e.target.value) : e.target.value });

  return (
    <>
      <PageHeader
        title="Organization"
        description="Your business profile. It appears on quotations and invoices."
      />
      {error ? <Alert>{error}</Alert> : null}
      {saved ? <Alert tone="success">Changes saved.</Alert> : null}
      <form onSubmit={onSubmit} noValidate>
        <Section title="Profile">
          <Row>
            <Field label="Business name" htmlFor="display_name" error={fieldErrors.display_name}>
              <Input
                id="display_name"
                value={form.display_name}
                onChange={set("display_name")}
                disabled={!editable}
              />
            </Field>
            <Field label="Legal name" htmlFor="legal_name" error={fieldErrors.legal_name}>
              <Input
                id="legal_name"
                value={form.legal_name}
                onChange={set("legal_name")}
                disabled={!editable}
              />
            </Field>
          </Row>
          <Field label="Workspace URL" htmlFor="slug" hint="Cannot be changed.">
            <Input id="slug" value={form.slug} disabled />
          </Field>
        </Section>
        <Section title="Regional settings">
          <Row>
            <Field label="Timezone" htmlFor="timezone" error={fieldErrors.timezone}>
              <Input id="timezone" value={form.timezone} onChange={set("timezone")} disabled={!editable} />
            </Field>
            <Field label="Financial year starts" htmlFor="fy">
              <Select
                id="fy"
                value={form.fy_start_month}
                onChange={set("fy_start_month")}
                disabled={!editable}
              >
                {MONTHS.map((m, i) => (
                  <option key={m} value={i + 1}>
                    {m}
                  </option>
                ))}
              </Select>
            </Field>
          </Row>
          <Row>
            <Field
              label="Country"
              htmlFor="country"
              hint="Sets tax rules, address format and numbering. Cannot change once documents exist."
              error={fieldErrors.country}
            >
              <CountrySelect
                id="country"
                value={form.country}
                onChange={(c) => {
                  const p = getCountryPack(c);
                  setForm({ ...form, country: c, tax_regime: p.taxRegimes[0] ?? "none", locale: p.locale });
                }}
                disabled={!editable}
              />
            </Field>
            <Field
              label="Base currency"
              htmlFor="currency"
              hint="Used for reports; each document can be in another currency"
              error={fieldErrors.default_currency}
            >
              <CurrencySelect
                id="currency"
                value={form.default_currency}
                onChange={(c) => setForm({ ...form, default_currency: c })}
                disabled={!editable}
              />
            </Field>
          </Row>
          <Row>
            <Field label="Tax" htmlFor="regime" error={fieldErrors.tax_regime}>
              <Select id="regime" value={form.tax_regime} onChange={set("tax_regime")} disabled={!editable}>
                {[...new Set([...getCountryPack(form.country).taxRegimes, "none" as const])].map((r) => (
                  <option key={r} value={r}>
                    {REGIME_LABEL[r]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field
              label="Number and date format"
              htmlFor="locale"
              hint={`Example: ${new Intl.NumberFormat(form.locale || "en", { minimumFractionDigits: 2 }).format(1234567.5)} · ${new Intl.DateTimeFormat(form.locale || "en", { dateStyle: "medium" }).format(new Date(2026, 11, 15))}`}
              error={fieldErrors.locale}
            >
              <Select id="locale" value={form.locale} onChange={set("locale")} disabled={!editable}>
                {[...new Set([form.locale, "en-IN", "en-GB", "en-US", "en-AE", "en"])].map((l) => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))}
              </Select>
            </Field>
          </Row>
          {editable ? (
            <Actions>
              <Button type="submit" variant="primary" loading={busy}>
                Save changes
              </Button>
            </Actions>
          ) : null}
        </Section>
      </form>
    </>
  );
}
