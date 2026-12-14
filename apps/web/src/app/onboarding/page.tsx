"use client";

import { useState, type FormEvent } from "react";
import { apiPost } from "@/lib/api";
import { SessionProvider, useSession } from "@/lib/session";
import { useSubmit } from "@/lib/use-submit";
import { Alert, Button, Field, Input, Row, Select } from "@/components/ui";
import { AuthCard } from "../(auth)/auth-card";

const slugify = (v: string) =>
  v
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);

function OnboardingForm() {
  const { me } = useSession();
  const [form, setForm] = useState({ display_name: "", legal_name: "", slug: "", fy_start_month: 4 });
  const [slugTouched, setSlugTouched] = useState(false);
  const { busy, error, fieldErrors, run } = useSubmit();

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const ok = await run(() =>
      apiPost("/organizations", { ...form, legal_name: form.legal_name || form.display_name }),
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
          hint="As registered, e.g. Acme Technologies Pvt Ltd."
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
          <Field label="Financial year starts" htmlFor="fy">
            <Select
              id="fy"
              value={form.fy_start_month}
              onChange={(e) => setForm({ ...form, fy_start_month: Number(e.target.value) })}
            >
              <option value={4}>April (India)</option>
              <option value={1}>January</option>
            </Select>
          </Field>
        </Row>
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
