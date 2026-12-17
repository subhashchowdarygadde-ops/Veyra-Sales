"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { apiGet, apiPost } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import type { Me } from "@/lib/session";
import { useSubmit } from "@/lib/use-submit";
import { Alert, Button, ButtonLink, Field, Input } from "@/components/ui";
import { AuthCard } from "../../auth-card";

interface InvitationInfo {
  status: "pending" | "expired" | "accepted" | "revoked";
  organization_name: string;
  email: string;
  name: string | null;
  role_name: string;
  invited_by_name: string;
  expires_at: string;
  account_exists: boolean;
}

/**
 * The page behind an invitation email. New people choose their name and password once; people
 * who already use VEYRA sign in with the invited address and join with one click.
 */
export default function AcceptInvitationPage() {
  const { token } = useParams<{ token: string }>();
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [info, setInfo] = useState<InvitationInfo | null | undefined>(undefined);
  const [form, setForm] = useState({ name: "", password: "", confirm: "" });
  const { busy, error, fieldErrors, run } = useSubmit();

  useEffect(() => {
    apiGet<Me>("/me").then(setMe, () => setMe(null));
    apiPost<InvitationInfo>("/invitations/inspect", { token }).then(
      (i) => {
        setInfo(i);
        setForm((f) => ({ ...f, name: f.name || i.name || "" }));
      },
      () => setInfo(null),
    );
  }, [token]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const body = me ? { token } : { token, name: form.name, password: form.password };
    const ok = await run(() => apiPost("/invitations/accept", body));
    if (ok !== undefined) window.location.assign("/dashboard");
  }

  if (me === undefined || info === undefined) return null;

  if (info === null || info.status !== "pending") {
    const text =
      info?.status === "accepted"
        ? "This invitation has already been used. Sign in with your email address and password."
        : info?.status === "revoked"
          ? `This invitation was withdrawn. Ask ${info.invited_by_name} at ${info.organization_name} to invite you again if you still need access.`
          : info?.status === "expired"
            ? `This invitation expired on ${formatDateTime(info.expires_at)}. Ask ${info.invited_by_name} at ${info.organization_name} to send a new one.`
            : "This invitation link isn't valid. It may have been replaced by a newer invitation: check your inbox for the latest email.";
    return (
      <AuthCard
        title={info?.status === "accepted" ? "Invitation already accepted" : "This link can't be used"}
        subtitle={text}
        footer={<Link href="/login">Go to sign in</Link>}
      >
        {null}
      </AuthCard>
    );
  }

  const wrongAccount = me && me.user.email.toLowerCase() !== info.email.toLowerCase();
  const mismatch = !me && form.confirm !== "" && form.confirm !== form.password;
  return (
    <AuthCard
      title={`Join ${info.organization_name}`}
      subtitle={`${info.invited_by_name} invited ${info.email} to VEYRA Sales as ${info.role_name}.`}
    >
      {error ? <Alert>{error}</Alert> : null}
      {wrongAccount ? (
        <>
          <Alert>
            You’re signed in as {me.user.email}, but this invitation is for {info.email}. Sign out, then open
            the link again.
          </Alert>
          <Button
            variant="primary"
            block
            onClick={() => void apiPost("/auth/logout").then(() => window.location.reload())}
          >
            Sign out
          </Button>
        </>
      ) : me ? (
        <form onSubmit={onSubmit} noValidate>
          <p className="muted">
            You’re signed in as {me.user.email}. Accept to add {info.organization_name} to your account.
          </p>
          <Button type="submit" variant="primary" block loading={busy}>
            Accept invitation
          </Button>
        </form>
      ) : info.account_exists ? (
        <>
          <p className="muted">
            {info.email} already has a VEYRA Sales account. Sign in with it to accept, no new password needed.
          </p>
          <ButtonLink
            variant="primary"
            href={`/login?next=${encodeURIComponent(`/invite/${token}`)}`}
            style={{ width: "100%" }}
          >
            Sign in to accept
          </ButtonLink>
        </>
      ) : (
        <form onSubmit={onSubmit} noValidate>
          <Field label="Work email" htmlFor="email" hint="Your sign-in. It can't be changed here.">
            <Input id="email" value={info.email} readOnly />
          </Field>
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
          <Field
            label="Confirm password"
            htmlFor="confirm"
            error={mismatch ? "The passwords don't match" : undefined}
          >
            <Input
              id="confirm"
              type="password"
              autoComplete="new-password"
              value={form.confirm}
              onChange={(e) => setForm({ ...form, confirm: e.target.value })}
            />
          </Field>
          <Button
            type="submit"
            variant="primary"
            block
            loading={busy}
            disabled={!form.name.trim() || form.password.length < 12 || form.confirm !== form.password}
          >
            Create account and join
          </Button>
          <p className="muted" style={{ fontSize: 12, marginTop: 12, textAlign: "center" }}>
            The link works once and expires {formatDateTime(info.expires_at)}. After this you sign in with
            your email and password.
          </p>
        </form>
      )}
    </AuthCard>
  );
}
