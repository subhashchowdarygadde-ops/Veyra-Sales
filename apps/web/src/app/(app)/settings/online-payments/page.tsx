"use client";

import { useState, type ReactNode } from "react";
import { apiPatch, apiPost } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { WEBHOOK_EVENTS, type Gateway, type GatewayList, type GatewayProvider } from "@/lib/online";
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

/** What the settings screen says about each provider's keys. */
const COPY: Record<
  GatewayProvider,
  {
    intro: string;
    secretLabel: string;
    secretPlaceholder: string;
    publicLabel: string;
    publicPlaceholder: string;
    publicRequired: boolean;
    webhookPlaceholder: string;
    webhookHint: string;
  }
> = {
  stripe: {
    intro:
      "Use a secret key or a restricted key with write access to Checkout Sessions and Refunds and read access to Payment Intents. Start with test-mode keys (sk_test_…) and switch to live keys when you are ready.",
    secretLabel: "Secret or restricted key",
    secretPlaceholder: "sk_test_… or rk_test_…",
    publicLabel: "Publishable key (optional)",
    publicPlaceholder: "pk_test_…",
    publicRequired: false,
    webhookPlaceholder: "whsec_…",
    webhookHint: "Starts with whsec_. Shown once by Stripe when you add the endpoint.",
  },
  razorpay: {
    intro:
      "In the Razorpay Dashboard under Account & Settings → API Keys, generate a key. Paste the key id and the key secret. Start with test-mode keys (rzp_test_…) and switch to live keys when your account is activated.",
    secretLabel: "Key secret",
    secretPlaceholder: "Shown once by Razorpay",
    publicLabel: "Key id",
    publicPlaceholder: "rzp_test_…",
    publicRequired: true,
    webhookPlaceholder: "The secret you typed in Razorpay",
    webhookHint:
      "Razorpay asks you to choose this secret when you add the webhook. Enter the same value here.",
  },
};

/**
 * Online payments settings: the organization connects its own Stripe and/or Razorpay account by
 * pasting its API keys and the webhook secret. Keys are checked with the gateway, stored encrypted,
 * and never shown again (only a hint such as sk_test_…4242). With both connected, INR invoices go
 * to Razorpay and other currencies to Stripe.
 */
export default function OnlinePaymentsSettingsPage() {
  const { can } = useSession();
  const list = useResource<GatewayList>("/payment-gateways");
  const [notice, setNotice] = useState<string | null>(null);
  if (list.loading && !list.data) return <Loading />;
  if (list.error || !list.data) return <Alert>{list.error?.message ?? "Could not load"}</Alert>;
  const manage = can("billing_settings:manage");
  const reload = (msg: string) => {
    setNotice(msg);
    void list.reload();
  };
  const providers = list.data.available_providers;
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
      {list.data.gateways.map((g) => (
        <GatewayPanel key={g.id} g={g} manage={manage} onChanged={reload} />
      ))}
      {list.data.gateways.length > 1 ? (
        <Alert tone="info">
          Both gateways are connected: invoices in INR are paid through Razorpay and other currencies through
          Stripe. Turn one off to send everything to the other.
        </Alert>
      ) : null}
      {manage && list.data.configured
        ? providers.map((p) => (
            <ConnectGateway
              key={p.provider}
              provider={p.provider}
              label={p.label}
              existing={list.data!.gateways.find((g) => g.provider === p.provider) ?? null}
              onDone={reload}
            />
          ))
        : null}
      <Panel title="How it works">
        <ul style={{ margin: 0, paddingLeft: 18, fontSize: 14, lineHeight: 1.6 }}>
          <li>Each invoice&apos;s customer link shows a Pay button for the balance due.</li>
          <li>
            The customer pays on the gateway&apos;s own page (Stripe Checkout or a Razorpay Payment Link);
            card and UPI details never reach VEYRA Sales.
          </li>
          <li>
            The invoice is marked paid only after the gateway sends a signed webhook and VEYRA Sales reads the
            payment back from the gateway. Coming back to the invoice page is not enough.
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
          ...(g.provider === "razorpay"
            ? [["Key id", <code key="p">{g.public_key}</code>] as [string, ReactNode]]
            : []),
          [g.provider === "razorpay" ? "Key secret" : "Secret key", <code key="k">{g.secret_key_hint}</code>],
          // Razorpay keys do not expose the merchant id: the key id is the account.
          ...(g.provider === "razorpay" ? [] : [["Account", g.account_id ?? "—"] as [string, ReactNode]]),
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
            hint={COPY[g.provider].webhookHint}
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

function ConnectGateway({
  provider,
  label,
  existing,
  onDone,
}: {
  provider: GatewayProvider;
  label: string;
  existing: Gateway | null;
  onDone: (msg: string) => void;
}) {
  const { run, busy, error, fieldErrors } = useSubmit();
  const [f, setF] = useState({ secret_key: "", public_key: "", webhook_secret: "" });
  const set = (k: keyof typeof f, v: string) => setF({ ...f, [k]: v.trim() });
  const copy = COPY[provider];
  const id = (k: string) => `gw-${provider}-${k}`;
  return (
    <Panel title={existing ? `Replace ${label} keys` : `Connect ${label}`}>
      <p className="muted" style={{ marginTop: 0, fontSize: 14 }}>
        {copy.intro}
      </p>
      {error ? <Alert>{error}</Alert> : null}
      {copy.publicRequired ? (
        <Field label={copy.publicLabel} htmlFor={id("pk")} error={fieldErrors.public_key}>
          <Input
            id={id("pk")}
            autoComplete="off"
            placeholder={copy.publicPlaceholder}
            value={f.public_key}
            onChange={(e) => set("public_key", e.target.value)}
          />
        </Field>
      ) : null}
      <Field label={copy.secretLabel} htmlFor={id("sk")} error={fieldErrors.secret_key}>
        <Input
          id={id("sk")}
          type="password"
          autoComplete="off"
          placeholder={copy.secretPlaceholder}
          value={f.secret_key}
          onChange={(e) => set("secret_key", e.target.value)}
        />
      </Field>
      {!copy.publicRequired ? (
        <Field label={copy.publicLabel} htmlFor={id("pk")} error={fieldErrors.public_key}>
          <Input
            id={id("pk")}
            placeholder={copy.publicPlaceholder}
            value={f.public_key}
            onChange={(e) => set("public_key", e.target.value)}
          />
        </Field>
      ) : null}
      <Field
        label="Webhook secret"
        htmlFor={id("ws")}
        hint="You can add this after connecting: the webhook URL appears once the keys are saved."
        error={fieldErrors.webhook_secret}
      >
        <Input
          id={id("ws")}
          type="password"
          autoComplete="off"
          placeholder={copy.webhookPlaceholder}
          value={f.webhook_secret}
          onChange={(e) => set("webhook_secret", e.target.value)}
        />
      </Field>
      <Actions>
        <Button
          variant="primary"
          disabled={busy || f.secret_key.length < 8 || (copy.publicRequired && f.public_key.length < 8)}
          onClick={() =>
            void run(() =>
              apiPost<Gateway>("/payment-gateways", {
                provider,
                secret_key: f.secret_key,
                public_key: f.public_key || null,
                webhook_secret: f.webhook_secret || null,
              }),
            ).then((r) => {
              if (!r) return;
              setF({ secret_key: "", public_key: "", webhook_secret: "" });
              onDone(
                existing
                  ? `${label} keys replaced.`
                  : `${label} connected (${r.mode === "live" ? "live" : "test mode"}).`,
              );
            })
          }
        >
          {busy ? `Checking with ${label}…` : existing ? "Replace keys" : `Connect ${label}`}
        </Button>
      </Actions>
    </Panel>
  );
}
