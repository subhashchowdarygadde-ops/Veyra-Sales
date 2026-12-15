import { Decimal, getCurrency } from "@veyra-sales/money";
import type { Tx } from "../../../shared/db.js";
import { AppError, notFound } from "../../../shared/errors.js";
import type { SecretBox } from "../../../shared/secrets.js";
import type { GatewayCredentials, PaymentGatewayAdapter, Provider } from "../domain/adapter.js";

export type Adapters = Partial<Record<Provider, PaymentGatewayAdapter>>;

export interface GatewayRow {
  id: string;
  organization_id: string;
  provider: Provider;
  mode: "test" | "live";
  status: "active" | "disabled";
  public_key: string | null;
  secret_key_enc: Buffer;
  webhook_secret_enc: Buffer | null;
  secret_key_hint: string;
  webhook_path_token: string;
  account_id: string | null;
  verified_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

/** Decimal amount -> integer minor units as a string ("1180.00" INR -> "118000"). */
export function toMinor(amount: string, currency: string): string {
  const units = getCurrency(currency).minorUnits;
  const minor = new Decimal(amount).times(new Decimal(10).pow(units));
  if (!minor.isInteger()) throw new Error(`${amount} has more decimals than ${currency} allows`);
  return minor.toFixed(0);
}

/** Integer minor units -> decimal amount at the currency's precision ("118000" INR -> "1180.00"). */
export function fromMinor(minor: string, currency: string): string {
  const units = getCurrency(currency).minorUnits;
  return new Decimal(minor).dividedBy(new Decimal(10).pow(units)).toFixed(units);
}

export function notConfigured(): AppError {
  return new AppError(
    "gateway_not_configured",
    "Online payments are not set up on this server yet. An administrator must set GATEWAY_SECRETS_KEY.",
  );
}

export function adapterFor(adapters: Adapters, provider: Provider): PaymentGatewayAdapter {
  const a = adapters[provider];
  if (!a) throw new AppError("validation_failed", `${provider} is not available yet`);
  return a;
}

export async function loadGateway(tx: Tx, id: string): Promise<GatewayRow> {
  const { rows } = await tx.query<GatewayRow>("SELECT * FROM payment_gateways WHERE id = $1", [id]);
  if (!rows[0]) throw notFound("Payment gateway");
  return rows[0];
}

export function credentialsOf(box: SecretBox | null, g: GatewayRow): GatewayCredentials {
  if (!box) throw notConfigured();
  return {
    secretKey: box.open(g.secret_key_enc, g.organization_id),
    publicKey: g.public_key,
    webhookSecret: g.webhook_secret_enc ? box.open(g.webhook_secret_enc, g.organization_id) : null,
  };
}

export const PROVIDER_LABEL: Record<Provider, string> = { stripe: "Stripe", razorpay: "Razorpay" };

/** Retry delay for webhook processing: 1, 2, 4 … minutes, capped at 6 hours; stops after 12 tries. */
export function nextRetry(attempts: number, now: Date): Date | null {
  if (attempts >= 12) return null;
  const minutes = Math.min(2 ** (attempts - 1), 360);
  return new Date(now.getTime() + minutes * 60_000);
}
