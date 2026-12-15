"use client";

import { getCountryPack } from "@veyra-sales/country-packs";
import { useState, type FormEvent } from "react";
import { apiPost } from "@/lib/api";
import { SessionProvider, useSession } from "@/lib/session";
import { useSubmit } from "@/lib/use-submit";
import { Alert, Button, Field, Input, Row, Select } from "@/components/ui";
import { AuthCard } from "../(auth)/auth-card";
import { CountrySelect, CurrencySelect } from "@/components/geo/fields";

const MONTHS = Array.from({ length: 12 }, (_, i) =>
  new Intl.DateTimeFormat("en", { month: "long" }).format(new Date(2026, i, 1)),
);

/** Guess the country from the browser's timezone, for the first suggestion only. */
function guessCountry(): string {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (tz === "Asia/Kolkata" || tz === "Asia/Calcutta") return "IN";
  if (tz === "Asia/Dubai") return "AE";
  if (tz === "Europe/London") return "GB";
  if (tz.startsWith("America/")) return "US";
  return "";
}

const slugify = (v: string) =>
  v
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);

function OnboardingForm() {
  const { me } = useSession();
  const [form, setForm] = useState(() => {
    const country = guessCountry();
    const pack = getCountryPack(country || "IN");
    return {
      display_name: "",
      legal_name: "",
      slug: "",
      country,
      default_currency: country ? pack.currency : "",
      fy_start_month: pack.fyStartMonth,
      registered: true,
      standard_tax_rate: "",
    };
  });
  const pack = getCountryPack(form.country || "IN");
  // Countries without a dedicated pack need the standard VAT/GST rate to seed tax categories.
  const needsRate = Boolean(form.country) && !pack.dedicated && form.registered;
  const [slugTouched, setSlugTouched] = useState(false);
  const { busy, error, fieldErrors, run } = useSubmit();

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const ok = await run(() =>
      apiPost("/organizations", {
        slug: form.slug,
        display_name: form.display_name,
        legal_name: form.legal_name || form.display_name,
        country: form.country,
        default_currency: form.default_currency || undefined,
        fy_start_month: form.fy_start_month,
        tax_regime: form.registered ? pack.taxRegimes[0] : "none",
        ...(pack.timezone ? {} : { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
        ...(needsRate && form.standard_tax_rate ? { standard_tax_rate: form.standard_tax_rate } : {}),
      }),
    );
    if (ok !== undefined) window.location.assign("/dashboard");
  }

  return (
    <AuthCard
      title="Set up your organization"
      subtitle={`Hi ${me.user.name.split(" ")[0]}, tell us about your business. You can change this later.`}
    >
      {error ? <Alert>{error}</Alert> : null}
      <form onSubmit={onSubmit} noValidate>
        <Field label="Business name" htmlFor="display_name" error={fieldErrors.display_name}>
          <Input
            id="display_name"
            value={form.display_name}
            onChange={(e) =>
              setForm({
                ...form,
                display_name: e.target.value,
                slug: slugTouched ? form.slug : slugify(e.target.value),
              })
            }
          />
        </Field>
        <Field
          label="Legal name"
          htmlFor="legal_name"
          hint="As registered, e.g. Acme Technologies Ltd."
          error={fieldErrors.legal_name}
        >
          <Input
            id="legal_name"
            value={form.legal_name}
            onChange={(e) => setForm({ ...form, legal_name: e.target.value })}
            placeholder={form.display_name}
          />
        </Field>
        <Row>
          <Field label="Workspace URL" htmlFor="slug" error={fieldErrors.slug}>
            <Input
              id="slug"
              value={form.slug}
              onChange={(e) => {
                setSlugTouched(true);
                setForm({ ...form, slug: slugify(e.target.value) });
              }}
            />
          </Field>
          <Field label="Country" htmlFor="country" error={fieldErrors.country}>
            <CountrySelect
              id="country"
              value={form.country}
              onChange={(c) => {
                const next = getCountryPack(c || "IN");
                setForm({
                  ...form,
                  country: c,
                  default_currency: next.currency,
                  fy_start_month: next.fyStartMonth,
                });
              }}
            />
          </Field>
        </Row>
        <Row>
          <Field
            label="Currency"
            htmlFor="currency"
            hint="Your base currency for reports; each document can use another"
            error={fieldErrors.default_currency}
          >
            <CurrencySelect
              id="currency"
              value={form.default_currency}
              onChange={(c) => setForm({ ...form, default_currency: c })}
            />
          </Field>
          <Field label="Financial year starts" htmlFor="fy">
            <Select
              id="fy"
              value={form.fy_start_month}
              onChange={(e) => setForm({ ...form, fy_start_month: Number(e.target.value) })}
            >
              {MONTHS.map((m, i) => (
                <option key={m} value={i + 1}>
                  {m}
                </option>
              ))}
            </Select>
          </Field>
        </Row>
        <Field
          label={`Registered for ${pack.taxLabel}?`}
          htmlFor="registered"
          hint={
            form.registered
              ? `${pack.taxLabel} is charged once you add your registration number in settings`
              : "Documents will carry no tax. You can change this later."
          }
          error={fieldErrors.tax_regime}
        >
          <Select
            id="registered"
            value={form.registered ? "yes" : "no"}
            onChange={(e) => setForm({ ...form, registered: e.target.value === "yes" })}
          >
            <option value="yes">Yes</option>
            <option value="no">No</option>
          </Select>
        </Field>
        {needsRate ? (
          <Field
            label={`Standard ${pack.taxLabel} rate (%)`}
            htmlFor="std_rate"
            hint="Used to create your first tax categories; check it with your tax adviser"
            error={fieldErrors.standard_tax_rate}
          >
            <Input
              id="std_rate"
              inputMode="decimal"
              value={form.standard_tax_rate}
              onChange={(e) => setForm({ ...form, standard_tax_rate: e.target.value })}
            />
          </Field>
        ) : null}
        <Button type="submit" variant="primary" block loading={busy}>
          Create organization
        </Button>
      </form>
    </AuthCard>
  );
}

export default function OnboardingPage() {
  return (
    <SessionProvider requireOrganization={false}>
      <OnboardingForm />
    </SessionProvider>
  );
}
