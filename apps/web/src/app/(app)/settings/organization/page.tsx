"use client";

import { useEffect, useState, type FormEvent } from "react";
import { apiPatch } from "@/lib/api";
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
  default_currency: string;
  fy_start_month: number;
}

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
    const { slug: _slug, ...patch } = form;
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
                <option value={4}>April</option>
                <option value={1}>January</option>
              </Select>
            </Field>
          </Row>
          <Row>
            <Field label="Country" htmlFor="country" hint="ISO code, e.g. IN." error={fieldErrors.country}>
              <Input
                id="country"
                value={form.country}
                onChange={set("country")}
                disabled={!editable}
                maxLength={2}
              />
            </Field>
            <Field label="Default currency" htmlFor="currency" error={fieldErrors.default_currency}>
              <Input
                id="currency"
                value={form.default_currency}
                onChange={set("default_currency")}
                disabled={!editable}
                maxLength={3}
              />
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
