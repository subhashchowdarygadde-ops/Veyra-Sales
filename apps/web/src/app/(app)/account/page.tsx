"use client";

import { useState, type FormEvent } from "react";
import { apiPost } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useSubmit } from "@/lib/use-submit";
import { Actions, Alert, Button, Field, Input, PageHeader, Section } from "@/components/ui";

export default function AccountPage() {
  const { me } = useSession();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [mismatch, setMismatch] = useState(false);
  const [result, setResult] = useState<{ other_sessions_ended: number } | null>(null);
  const { busy, error, fieldErrors, run } = useSubmit();

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setResult(null);
    setMismatch(next !== confirm);
    if (next !== confirm) return;
    const res = await run(() =>
      apiPost<{ changed: true; other_sessions_ended: number }>("/auth/password", {
        current_password: current,
        new_password: next,
      }),
    );
    if (res !== undefined) {
      setResult(res);
      setCurrent("");
      setNext("");
      setConfirm("");
    }
  }

  return (
    <>
      <PageHeader title="Your account" description={`Signed in as ${me.user.name} (${me.user.email}).`} />
      {error ? <Alert>{error}</Alert> : null}
      {result ? (
        <Alert tone="success">
          Password changed.{" "}
          {result.other_sessions_ended
            ? `You were signed out on ${result.other_sessions_ended} other ${result.other_sessions_ended === 1 ? "device" : "devices"}.`
            : "You were not signed in anywhere else."}
        </Alert>
      ) : null}
      <form onSubmit={onSubmit} noValidate>
        <Section title="Change password">
          <Field label="Current password" htmlFor="current" error={fieldErrors.current_password}>
            <Input
              id="current"
              type="password"
              autoComplete="current-password"
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
              required
            />
          </Field>
          <Field
            label="New password"
            htmlFor="next"
            hint="At least 12 characters. Changing it signs you out on every other device."
            error={fieldErrors.new_password}
          >
            <Input
              id="next"
              type="password"
              autoComplete="new-password"
              value={next}
              onChange={(e) => setNext(e.target.value)}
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
          <Actions>
            <Button type="submit" variant="primary" loading={busy}>
              Change password
            </Button>
          </Actions>
        </Section>
      </form>
    </>
  );
}
