"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { apiPost } from "@/lib/api";
import { useSubmit } from "@/lib/use-submit";
import { Alert, Button, Field, Input } from "@/components/ui";
import { AuthCard } from "../auth-card";

export default function SignupPage() {
  const [form, setForm] = useState({ name: "", email: "", password: "" });
  const { busy, error, fieldErrors, run } = useSubmit();
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm({ ...form, [k]: e.target.value });

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const ok = await run(() => apiPost("/auth/signup", form));
    if (ok !== undefined) window.location.assign("/onboarding");
  }

  return (
    <AuthCard
      title="Create your account"
      subtitle="Start managing leads, deals and invoices in one place."
      footer={
        <>
          Already have an account? <Link href="/login">Sign in</Link>
        </>
      }
    >
      {error ? <Alert>{error}</Alert> : null}
      <form onSubmit={onSubmit} noValidate>
        <Field label="Full name" htmlFor="name" error={fieldErrors.name}>
          <Input
            id="name"
            autoComplete="name"
            value={form.name}
            onChange={set("name")}
            invalid={!!fieldErrors.name}
          />
        </Field>
        <Field label="Work email" htmlFor="email" error={fieldErrors.email}>
          <Input
            id="email"
            type="email"
            autoComplete="email"
            value={form.email}
            onChange={set("email")}
            invalid={!!fieldErrors.email}
          />
        </Field>
        <Field
          label="Password"
          htmlFor="password"
          hint="At least 12 characters."
          error={fieldErrors.password}
        >
          <Input
            id="password"
            type="password"
            autoComplete="new-password"
            value={form.password}
            onChange={set("password")}
            invalid={!!fieldErrors.password}
          />
        </Field>
        <Button type="submit" variant="primary" block loading={busy}>
          Create account
        </Button>
      </form>
    </AuthCard>
  );
}
