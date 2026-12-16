"use client";

import { useState } from "react";
import { ApiError, apiPost } from "@/lib/api";
import { formatDateTime, fullName } from "@/lib/format";
import type { PortalAccess } from "@/lib/portal";
import { useResource } from "@/lib/use-resource";
import { Alert, Badge, Button, Panel } from "@/components/ui";
import { crmStyles as s } from "./common";

interface ContactLite {
  id: string;
  first_name: string;
  last_name: string | null;
  email: string | null;
}

/**
 * Customer portal access for a company's contacts (ADR-0009). Giving access emails the contact a
 * one-time link; the contact then signs in with links sent to that address, never a password.
 */
export function PortalAccessPanel({
  companyId,
  contacts,
  canManage,
}: {
  companyId: string;
  contacts: ContactLite[];
  canManage: boolean;
}) {
  const access = useResource<PortalAccess[]>(`/companies/${companyId}/portal-access`);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  async function act(key: string, path: string, done: string) {
    setBusy(key);
    setMessage(null);
    try {
      await apiPost(path);
      setMessage({ tone: "success", text: done });
      await access.reload();
    } catch (e) {
      setMessage({ tone: "error", text: e instanceof ApiError ? e.message : "Could not reach the server" });
    } finally {
      setBusy(null);
    }
  }

  const active = new Map(
    (access.data ?? []).filter((a) => a.status === "active").map((a) => [a.contact_id, a]),
  );
  return (
    <Panel title="Customer portal">
      {message ? <Alert tone={message.tone}>{message.text}</Alert> : null}
      {contacts.length ? (
        <ul className={s.list} aria-label="Portal access">
          {contacts.map((ct) => {
            const a = active.get(ct.id);
            return (
              <li key={ct.id}>
                <span>
                  <span className={s.cellMain}>
                    {fullName(ct)} {a ? <Badge tone="success">Has access</Badge> : <Badge>No access</Badge>}
                  </span>
                  <span className={s.cellSub}>
                    {!ct.email
                      ? "Add an email address to give access"
                      : a
                        ? a.last_sign_in_at
                          ? `Last signed in ${formatDateTime(a.last_sign_in_at)}`
                          : `Invited ${formatDateTime(a.last_invited_at)}, not signed in yet`
                        : ct.email}
                  </span>
                </span>
                {canManage && ct.email ? (
                  a ? (
                    <span style={{ display: "flex", gap: 4 }}>
                      <Button
                        variant="ghost"
                        loading={busy === `resend-${ct.id}`}
                        onClick={() =>
                          void act(
                            `resend-${ct.id}`,
                            `/contacts/${ct.id}/portal-access`,
                            `Invitation sent again to ${ct.email}.`,
                          )
                        }
                      >
                        Resend
                      </Button>
                      <Button
                        variant="ghost"
                        loading={busy === `revoke-${ct.id}`}
                        aria-label={`Revoke portal access for ${fullName(ct)}`}
                        onClick={() =>
                          void act(
                            `revoke-${ct.id}`,
                            `/portal-access/${a.id}/revoke`,
                            `${fullName(ct)} can no longer sign in.`,
                          )
                        }
                      >
                        Revoke
                      </Button>
                    </span>
                  ) : (
                    <Button
                      loading={busy === `grant-${ct.id}`}
                      aria-label={`Give portal access to ${fullName(ct)}`}
                      onClick={() =>
                        void act(
                          `grant-${ct.id}`,
                          `/contacts/${ct.id}/portal-access`,
                          `Invitation emailed to ${ct.email}.`,
                        )
                      }
                    >
                      Give access
                    </Button>
                  )
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="muted" style={{ margin: 0, fontSize: 13 }}>
          Add a contact with an email address to give them access to the customer portal.
        </p>
      )}
    </Panel>
  );
}
