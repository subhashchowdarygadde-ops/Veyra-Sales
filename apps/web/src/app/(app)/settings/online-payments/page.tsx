"use client";

import { useState } from "react";
import { apiPatch, apiPost } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { WEBHOOK_EVENTS, type Gateway, type GatewayList } from "@/lib/online";
import { useSession } from "@/lib/session";
import { useResource } from "@/lib/use-resource";
import { useSubmit } from "@/lib/use-submit";
import {
  Actions,
  Alert,
  Badge,
  Button,
  Field,
  Input,
  KeyValue,
  Loading,
  PageHeader,
  Panel,
} from "@/components/ui";

/**
 * Online payments settings: the organization connects its own Stripe account by pasting a secret
 * (or restricted) key and the webhook signing secret. Keys are checked with Stripe, stored
 * encrypted, and never shown again (only a hint such as sk_test_…4242).
 */
export default function OnlinePaymentsSettingsPage() {
  const { can } = useSession();
  const list = useResource<GatewayList>("/payment-gateways");
  const [notice, setNotice] = useState<string | null>(null);
  if (list.loading && !list.data) return <Loading />;
  if (list.error || !list.data) return <Alert>{list.error?.message ?? "Could not load"}</Alert>;
  const manage = can("billing_settings:manage");
  const stripe = list.data.gateways.find((g) => g.provider === "stripe") ?? null;
  return (
    <>
      <PageHeader
        title="Online payments"
        description="Let customers pay invoices by card and other methods through your own payment gateway account."
      />
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      {!list.data.configured ? (
        <Alert tone="info">
          Online payments are not switched on for this installation yet. Ask your VEYRA Sales administrator to
          set the gateway encryption key (GATEWAY_SECRETS_KEY).
        </Alert>
      ) : null}
      {stripe ? (
        <GatewayPanel
          g={stripe}
          manage={manage}
          onChanged={(msg) => {
            setNotice(msg);
            void list.reload();
          }}
        />
      ) : null}
      {manage && list.data.configured ? (
        <ConnectStripe
          existing={stripe}
          onDone={(msg) => {
            setNotice(msg);
            void list.reload();
          }}
        />
      ) : null}
      <Panel title="How it works">
        <ul style={{ margin: 0, paddingLeft: 18, fontSize: 14, lineHeight: 1.6 }}>
          <li>Each invoice&apos;s customer link shows a Pay button for the balance due.</li>
          <li>The customer pays on Stripe&apos;s own checkout page; card details never reach VEYRA Sales.</li>
          <li>
            The invoice is marked paid only after Stripe confirms the payment with a signed webhook and VEYRA
            Sales reads the payment back from Stripe. Coming back to the invoice page is not enough.
          </li>
          <li>Repeated webhooks are ignored, so a payment is never recorded twice.</li>
          <li>
            Payments that need review (wrong amount, invoice already paid) appear under Billing → Online
            payments.
          </li>
        </ul>
      </Panel>
    </>
  );
}

function GatewayPanel({
  g,
  manage,
  onChanged,
}: {
  g: Gateway;
  manage: boolean;
  onChanged: (msg: string) => void;
}) {
  const { run, busy, error, fieldErrors } = useSubmit();
  const [secret, setSecret] = useState("");
  return (
    <Panel
      title={`${g.provider_label} account`}
      actions={
        <>
          <Badge tone={g.mode === "live" ? "accent" : "warning"}>
            {g.mode === "live" ? "Live" : "Test mode"}
          </Badge>
          <Badge tone={g.ready ? "success" : "neutral"}>
            {g.status === "disabled" ? "Turned off" : g.ready ? "Taking payments" : "Needs webhook secret"}
          </Badge>
        </>
      }
    >
      {error ? <Alert>{error}</Alert> : null}
      <KeyValue
        items={[
          ["Secret key", <code key="k">{g.secret_key_hint}</code>],
          ["Account", g.account_id ?? "—"],
          ["Last verified", g.verified_at ? formatDateTime(g.verified_at) : "—"],
          ["Webhook signing secret", g.has_webhook_secret ? "Saved" : "Not set"],
        ]}
      />
      <Field
        label="Webhook endpoint URL"
        htmlFor="gw-url"
        hint={`In the ${g.provider_label} dashboard, add this endpoint and send these events: ${WEBHOOK_EVENTS[g.provider].join(", ")}.`}
      >
        <Input id="gw-url" readOnly value={g.webhook_url} onFocus={(e) => e.currentTarget.select()} />
      </Field>
      {manage ? (
        <>
          <Field
            label={g.has_webhook_secret ? "Replace webhook signing secret" : "Webhook signing secret"}
            htmlFor="gw-whsec"
            hint="Starts with whsec_. Shown once by Stripe when you add the endpoint."
            error={fieldErrors.webhook_secret}
          >
            <Input
              id="gw-whsec"
              type="password"
              autoComplete="off"
              value={secret}
              onChange={(e) => setSecret(e.target.value.trim())}
            />
          </Field>
          <Actions>
            <Button
              disabled={busy || secret.length < 8}
              onClick={() =>
                void run(() => apiPatch(`/payment-gateways/${g.id}`, { webhook_secret: secret })).then(
                  (r) => r && (setSecret(""), onChanged("Webhook signing secret saved.")),
                )
              }
            >
              Save secret
            </Button>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() =>
                void run(() => apiPost(`/payment-gateways/${g.id}/test`)).then(
                  (r) => r && onChanged(`${g.provider_label} keys checked: they work.`),
                )
              }
            >
              Test connection
            </Button>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() =>
                void run(() =>
                  apiPatch(`/payment-gateways/${g.id}`, {
                    status: g.status === "active" ? "disabled" : "active",
                  }),
                ).then(
                  (r) =>
                    r &&
                    onChanged(
                      g.status === "active" ? "Online payments turned off." : "Online payments turned on.",
                    ),
                )
              }
            >
              {g.status === "active" ? "Turn off" : "Turn on"}
            </Button>
          </Actions>
        </>
      ) : null}
    </Panel>
  );
}

function ConnectStripe({ existing, onDone }: { existing: Gateway | null; onDone: (msg: string) => void }) {
  const { run, busy, error, fieldErrors } = useSubmit();
  const [f, setF] = useState({ secret_key: "", public_key: "", webhook_secret: "" });
  const set = (k: keyof typeof f, v: string) => setF({ ...f, [k]: v.trim() });
  return (
    <Panel title={existing ? "Replace Stripe keys" : "Connect Stripe"}>
      <p className="muted" style={{ marginTop: 0, fontSize: 14 }}>
        Use a secret key or a restricted key with write access to Checkout Sessions and Refunds and read
        access to Payment Intents. Start with test-mode keys (sk_test_…) and switch to live keys when you are
        ready.
      </p>
      {error ? <Alert>{error}</Alert> : null}
      <Field label="Secret or restricted key" htmlFor="gw-sk" error={fieldErrors.secret_key}>
        <Input
          id="gw-sk"
          type="password"
          autoComplete="off"
          placeholder="sk_test_… or rk_test_…"
          value={f.secret_key}
          onChange={(e) => set("secret_key", e.target.value)}
        />
      </Field>
      <Field label="Publishable key (optional)" htmlFor="gw-pk" error={fieldErrors.public_key}>
        <Input
          id="gw-pk"
          placeholder="pk_test_…"
          value={f.public_key}
          onChange={(e) => set("public_key", e.target.value)}
        />
      </Field>
      <Field
        label="Webhook signing secret"
        htmlFor="gw-ws"
        hint="You can add this after connecting: the webhook URL appears once the keys are saved."
        error={fieldErrors.webhook_secret}
      >
        <Input
          id="gw-ws"
          type="password"
          autoComplete="off"
          placeholder="whsec_…"
          value={f.webhook_secret}
          onChange={(e) => set("webhook_secret", e.target.value)}
        />
      </Field>
      <Actions>
        <Button
          variant="primary"
          disabled={busy || f.secret_key.length < 8}
          onClick={() =>
            void run(() =>
              apiPost<Gateway>("/payment-gateways", {
                provider: "stripe",
                secret_key: f.secret_key,
                public_key: f.public_key || null,
                webhook_secret: f.webhook_secret || null,
              }),
            ).then((r) => {
              if (!r) return;
              setF({ secret_key: "", public_key: "", webhook_secret: "" });
              onDone(
                existing
                  ? "Stripe keys replaced."
                  : `Stripe connected (${r.mode === "live" ? "live" : "test mode"}).`,
              );
            })
          }
        >
          {busy ? "Checking with Stripe…" : existing ? "Replace keys" : "Connect Stripe"}
        </Button>
      </Actions>
    </Panel>
  );
}
