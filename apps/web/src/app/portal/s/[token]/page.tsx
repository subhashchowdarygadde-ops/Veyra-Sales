"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { apiPost } from "@/lib/api";
import { useSubmit } from "@/lib/use-submit";
import { Alert, Button } from "@/components/ui";
import { AuthCard } from "../../../(auth)/auth-card";

/**
 * Opening a portal link. Signing in waits for a click, so that email scanners that open links
 * do not use up the one-time link.
 */
export default function PortalLinkPage() {
  const { token } = useParams<{ token: string }>();
  const { busy, error, run } = useSubmit();

  async function signIn() {
    const ok = await run(() => apiPost("/portal/sign-in", { token }));
    if (ok !== undefined) window.location.assign("/portal");
  }

  return (
    <AuthCard
      title="Customer portal"
      subtitle="Continue to see your invoices, quotations, payments and statement."
      footer={<Link href="/portal/sign-in">Ask for a new link</Link>}
    >
      {error ? <Alert>{error}</Alert> : null}
      <Button variant="primary" block loading={busy} onClick={() => void signIn()}>
        Continue to the portal
      </Button>
    </AuthCard>
  );
}
