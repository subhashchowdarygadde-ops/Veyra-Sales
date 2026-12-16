"use client";

import { useState, type FormEvent } from "react";
import { apiPatch } from "@/lib/api";
import type { PortalMe } from "@/lib/portal";
import { useSubmit } from "@/lib/use-submit";
import { Alert, Button, Field, Input, KeyValue, PageHeader, Section } from "@/components/ui";
import { usePortalMe } from "../portal-context";

/** The customer's own contact details: name, phone and job title. */
export default function PortalProfilePage() {
  const { me, reload } = usePortalMe();
  const [form, setForm] = useState({
    first_name: me.first_name,
    last_name: me.last_name ?? "",
    phone: me.phone ?? "",
    job_title: me.job_title ?? "",
  });
  const [saved, setSaved] = useState(false);
  const { busy, error, fieldErrors, run } = useSubmit();

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSaved(false);
    const r = await run(() => apiPatch<PortalMe>("/portal/me", form));
    if (r !== undefined) {
      setSaved(true);
      await reload();
    }
  }

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm({ ...form, [k]: e.target.value });
  return (
    <>
      <PageHeader title="My details" description={`How ${me.organization} reaches you.`} />
      <Section>
        <KeyValue
          items={[
            ["Email", me.email],
            ["Company", me.company_legal_name ?? me.company_name],
          ]}
        />
        <p className="muted" style={{ fontSize: 13 }}>
          To change your email address or company details, contact {me.organization}.
        </p>
      </Section>
      <Section title="Contact details">
        {saved ? <Alert tone="success">Saved. {me.organization} will see the new details.</Alert> : null}
        {error ? <Alert>{error}</Alert> : null}
        <form onSubmit={onSubmit} noValidate style={{ maxWidth: 480 }}>
          <Field label="First name" htmlFor="pf-first" error={fieldErrors.first_name}>
            <Input
              id="pf-first"
              value={form.first_name}
              onChange={set("first_name")}
              autoComplete="given-name"
            />
          </Field>
          <Field label="Last name" htmlFor="pf-last" error={fieldErrors.last_name}>
            <Input
              id="pf-last"
              value={form.last_name}
              onChange={set("last_name")}
              autoComplete="family-name"
            />
          </Field>
          <Field label="Phone" htmlFor="pf-phone" error={fieldErrors.phone}>
            <Input id="pf-phone" value={form.phone} onChange={set("phone")} autoComplete="tel" />
          </Field>
          <Field label="Job title" htmlFor="pf-title" error={fieldErrors.job_title}>
            <Input id="pf-title" value={form.job_title} onChange={set("job_title")} />
          </Field>
          <Button type="submit" variant="primary" loading={busy}>
            Save
          </Button>
        </form>
      </Section>
    </>
  );
}
