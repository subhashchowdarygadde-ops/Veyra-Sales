"use client";

import { useEffect, useState, type FormEvent } from "react";
import { apiPost } from "@/lib/api";
import { useSubmit } from "@/lib/use-submit";
import { Alert, Button, Field, Input } from "@/components/ui";
import { AuthCard } from "../../(auth)/auth-card";

/** Customer portal sign-in: no password, a one-time link is emailed to the address. */
export default function PortalSignInPage() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const { busy, error, run } = useSubmit();
  const [ended, setEnded] = useState(false);
  useEffect(() => setEnded(new URLSearchParams(window.location.search).has("ended")), []);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const ok = await run(() => apiPost("/portal/sign-in/request", { email }));
    if (ok !== undefined) setSent(true);
  }

  return (
    <AuthCard
      title="Customer portal"
      subtitle="See your invoices, quotations, payments and statement, and pay online."
    >
      {ended && !sent ? <Alert tone="info">Your portal session has ended. Sign in again.</Alert> : null}
      {sent ? (
        <Alert tone="success">
          If {email} has access to a customer portal, we have emailed a sign-in link to it. The link works
          once and expires in 15 minutes.
        </Alert>
      ) : (
        <>
          {error ? <Alert>{error}</Alert> : null}
          <form onSubmit={onSubmit} noValidate>
            <Field
              label="Your email address"
              htmlFor="portal-email"
              hint="The address your supplier has on file."
            >
              <Input
                id="portal-email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </Field>
            <Button type="submit" variant="primary" block loading={busy} disabled={!email.trim()}>
              Email me a sign-in link
            </Button>
          </form>
        </>
      )}
    </AuthCard>
  );
}
