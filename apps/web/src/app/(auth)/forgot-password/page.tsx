"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { apiPost } from "@/lib/api";
import { useSubmit } from "@/lib/use-submit";
import { Alert, Button, Field, Input } from "@/components/ui";
import { AuthCard } from "../auth-card";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const { busy, error, fieldErrors, run } = useSubmit();

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const ok = await run(() => apiPost("/auth/password-reset/request", { email }));
    if (ok !== undefined) setSent(true);
  }

  return (
    <AuthCard
      title="Reset your password"
      subtitle="We'll email you a link to choose a new password."
      footer={<Link href="/login">Back to sign in</Link>}
    >
      {error ? <Alert>{error}</Alert> : null}
      {sent ? (
        <Alert tone="success">
          If {email} belongs to a VEYRA Sales account, a reset link is on its way. It works once and expires
          in 30 minutes.
        </Alert>
      ) : (
        <form onSubmit={onSubmit} noValidate>
          <Field label="Work email" htmlFor="email" error={fieldErrors.email}>
            <Input
              id="email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </Field>
          <Button type="submit" variant="primary" block loading={busy}>
            Email me a reset link
          </Button>
        </form>
      )}
    </AuthCard>
  );
}
