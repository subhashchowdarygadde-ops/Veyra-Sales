"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { apiPost } from "@/lib/api";
import { useSubmit } from "@/lib/use-submit";
import { Alert, Button, Field, Input } from "@/components/ui";
import { AuthCard } from "../auth-card";

export default function ResetPasswordPage() {
  // The token arrives in the URL fragment, which the browser never sends to a server.
  const [token, setToken] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [mismatch, setMismatch] = useState(false);
  const [done, setDone] = useState(false);
  const { busy, error, fieldErrors, run } = useSubmit();

  useEffect(() => {
    const t = new URLSearchParams(window.location.hash.slice(1)).get("token");
    setToken(t ?? "");
    // Drop the token from the address bar and history.
    if (t) window.history.replaceState(null, "", window.location.pathname);
  }, []);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setMismatch(password !== confirm);
    if (password !== confirm) return;
    const ok = await run(() => apiPost("/auth/password-reset", { token, new_password: password }));
    if (ok !== undefined) setDone(true);
  }

  const linkProblem = token === "" || fieldErrors.token;
  return (
    <AuthCard
      title="Choose a new password"
      subtitle="Use at least 12 characters. A short sentence works well."
      footer={<Link href="/login">Back to sign in</Link>}
    >
      {done ? (
        <>
          <Alert tone="success">Your password is changed and you are signed out everywhere.</Alert>
          <Link href="/login">Sign in with your new password</Link>
        </>
      ) : linkProblem ? (
        <Alert>
          This link has expired or was already used. <Link href="/forgot-password">Ask for a new one</Link>.
        </Alert>
      ) : (
        <>
          {error ? <Alert>{error}</Alert> : null}
          <form onSubmit={onSubmit} noValidate>
            <Field label="New password" htmlFor="password" error={fieldErrors.new_password}>
              <Input
                id="password"
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </Field>
            <Field
              label="Repeat the new password"
              htmlFor="confirm"
              error={mismatch ? "The two passwords are different" : undefined}
            >
              <Input
                id="confirm"
                type="password"
                autoComplete="new-password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                required
              />
            </Field>
            <Button type="submit" variant="primary" block loading={busy || token === null}>
              Set new password
            </Button>
          </form>
        </>
      )}
    </AuthCard>
  );
}
