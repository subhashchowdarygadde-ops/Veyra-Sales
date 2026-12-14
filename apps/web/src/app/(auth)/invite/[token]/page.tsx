"use client";

import { useParams } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { apiGet, apiPost } from "@/lib/api";
import type { Me } from "@/lib/session";
import { useSubmit } from "@/lib/use-submit";
import { Alert, Button, Field, Input } from "@/components/ui";
import { AuthCard } from "../../auth-card";

export default function AcceptInvitationPage() {
  const { token } = useParams<{ token: string }>();
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [form, setForm] = useState({ name: "", password: "" });
  const { busy, error, fieldErrors, run } = useSubmit();

  useEffect(() => {
    apiGet<Me>("/me").then(setMe, () => setMe(null));
  }, []);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const body = me ? { token } : { token, ...form };
    const ok = await run(() => apiPost("/invitations/accept", body));
    if (ok !== undefined) window.location.assign("/dashboard");
  }

  if (me === undefined) return null;
  return (
    <AuthCard
      title="Join your team"
      subtitle={
        me
          ? `You're signed in as ${me.user.email}. Accept to join the organization.`
          : "Create your account to accept the invitation."
      }
    >
      {error ? <Alert>{error}</Alert> : null}
      <form onSubmit={onSubmit} noValidate>
        {!me ? (
          <>
            <Field label="Full name" htmlFor="name" error={fieldErrors.name}>
              <Input
                id="name"
                autoComplete="name"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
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
                onChange={(e) => setForm({ ...form, password: e.target.value })}
              />
            </Field>
          </>
        ) : null}
        <Button type="submit" variant="primary" block loading={busy}>
          Accept invitation
        </Button>
      </form>
    </AuthCard>
  );
}
