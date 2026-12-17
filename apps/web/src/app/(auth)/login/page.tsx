"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { apiPost } from "@/lib/api";
import { useSubmit } from "@/lib/use-submit";
import { Alert, Button, Field, Input } from "@/components/ui";
import { AuthCard } from "../auth-card";

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const { busy, error, run } = useSubmit();

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const ok = await run(() => apiPost("/auth/login", { email, password }));
    if (ok !== undefined) {
      // Back to where sign-in was asked for (only paths on this site, e.g. an invitation).
      const next = new URLSearchParams(window.location.search).get("next");
      window.location.assign(next && /^\/(?![/\\])/.test(next) ? next : "/dashboard");
    }
  }

  return (
    <AuthCard
      title="Sign in"
      subtitle="Welcome back to VEYRA Sales."
      footer={
        <>
          New to VEYRA Sales? <Link href="/signup">Create an account</Link>
        </>
      }
    >
      {error ? <Alert>{error}</Alert> : null}
      <form onSubmit={onSubmit} noValidate>
        <Field label="Work email" htmlFor="email">
          <Input
            id="email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
        </Field>
        <Field label="Password" htmlFor="password">
          <Input
            id="password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </Field>
        <Button type="submit" variant="primary" block loading={busy}>
          Sign in
        </Button>
        <p style={{ marginTop: "0.75rem", textAlign: "center" }}>
          <Link href="/forgot-password">Forgot your password?</Link>
        </p>
      </form>
    </AuthCard>
  );
}
