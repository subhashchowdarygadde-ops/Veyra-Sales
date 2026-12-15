import { createHmac, timingSafeEqual } from "node:crypto";
import {
  GatewayError,
  WebhookSignatureError,
  type AccountInfo,
  type CheckoutCreated,
  type CheckoutRequest,
  type CheckoutState,
  type GatewayCredentials,
  type PaymentGatewayAdapter,
  type RefundResult,
  type VerifiedEvent,
} from "../domain/adapter.js";
import { formEncode, gatewayFetch } from "./http.js";

/**
 * Stripe adapter: hosted Checkout Sessions in payment mode, read back with the PaymentIntent
 * expanded, refunds against the PaymentIntent, and signed webhooks.
 * API reference: https://docs.stripe.com/api/checkout/sessions (version pinned below).
 * Webhook signatures: header `Stripe-Signature: t=<unix>,v1=<hex>[,v1=...]`, HMAC-SHA256 of
 * `${t}.${rawBody}` with the endpoint's signing secret; 5-minute tolerance, any v1 may match
 * (Stripe sends two while a secret is being rolled).
 */
export const STRIPE_API_VERSION = "2026-11-18.endive";
const TOLERANCE_SECONDS = 300;
const THREE_DECIMAL = new Set(["BHD", "JOD", "KWD", "OMR", "TND"]);

interface StripeSession {
  id: string;
  url: string | null;
  status: "open" | "complete" | "expired";
  payment_status: "paid" | "unpaid" | "no_payment_required";
  amount_total: number | null;
  currency: string | null;
  client_reference_id: string | null;
  livemode: boolean;
  expires_at: number | null;
  metadata: Record<string, string> | null;
  payment_intent:
    | string
    | null
    | {
        id: string;
        status: string;
        last_payment_error?: { code?: string; decline_code?: string; message?: string } | null;
      };
}

export class StripeAdapter implements PaymentGatewayAdapter {
  readonly provider = "stripe" as const;

  constructor(
    private readonly apiBase: string,
    private readonly timeoutMs: number,
  ) {}

  private async call<T>(
    creds: GatewayCredentials,
    method: "GET" | "POST",
    path: string,
    params?: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<T> {
    const encoded = params ? formEncode(params).join("&") : "";
    const headers: Record<string, string> = {
      Authorization: `Bearer ${creds.secretKey}`,
      "Stripe-Version": STRIPE_API_VERSION,
    };
    if (method === "POST") headers["Content-Type"] = "application/x-www-form-urlencoded";
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    return gatewayFetch<T>(
      {
        method,
        url: `${this.apiBase}${path}${method === "GET" && encoded ? `?${encoded}` : ""}`,
        headers,
        body: method === "POST" ? encoded : undefined,
        timeoutMs: this.timeoutMs,
      },
      (status, body) => {
        const e = (body as { error?: { message?: string; code?: string; type?: string } } | null)?.error;
        if (status === 401) return { message: "Stripe rejected the API key", code: "invalid_api_key" };
        if (status === 403)
          return {
            message: "The Stripe key is missing a permission VEYRA Sales needs",
            code: "permission_denied",
          };
        return { message: e?.message ?? `Stripe returned HTTP ${status}`, code: e?.code ?? e?.type };
      },
    );
  }

  isLiveKey(secretKey: string) {
    return /^(sk|rk)_live_/.test(secretKey);
  }

  supportsCurrency() {
    return true;
  }

  async verifyCredentials(creds: GatewayCredentials): Promise<AccountInfo> {
    if (!/^(sk|rk)_(test|live)_[A-Za-z0-9]{10,}$/.test(creds.secretKey))
      throw new GatewayError(
        "This does not look like a Stripe secret or restricted key (sk_… or rk_…)",
        false,
        400,
        "invalid_api_key",
      );
    // Listing sessions proves the key works and can use Checkout, which is what we need.
    const list = await this.call<{ data: unknown[] }>(creds, "GET", "/v1/checkout/sessions", { limit: 1 });
    if (!Array.isArray(list?.data)) throw new GatewayError("Unexpected answer from Stripe", false);
    let accountId = "unknown";
    try {
      accountId = (await this.call<{ id: string }>(creds, "GET", "/v1/account")).id;
    } catch (err) {
      // Restricted keys may not read the account; the key still works for payments.
      if (!(err instanceof GatewayError) || err.status !== 403) throw err;
    }
    return { accountId, livemode: this.isLiveKey(creds.secretKey) };
  }

  async createCheckout(creds: GatewayCredentials, req: CheckoutRequest): Promise<CheckoutCreated> {
    if (THREE_DECIMAL.has(req.currency) && !req.amountMinor.endsWith("0"))
      throw new GatewayError(
        `Stripe charges ${req.currency} in steps of 0.010; this amount cannot be paid online`,
        false,
        400,
        "amount_precision",
      );
    const session = await this.call<StripeSession>(
      creds,
      "POST",
      "/v1/checkout/sessions",
      {
        mode: "payment",
        client_reference_id: req.attemptId,
        success_url: req.successUrl,
        cancel_url: req.cancelUrl,
        customer_email: req.customerEmail ?? undefined,
        expires_at: Math.floor(req.expiresAt.getTime() / 1000),
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: req.currency.toLowerCase(),
              unit_amount: req.amountMinor,
              product_data: { name: req.description },
            },
          },
        ],
        metadata: req.metadata,
        payment_intent_data: { description: req.description, metadata: req.metadata },
      },
      `checkout-${req.attemptId}`,
    );
    if (!session.url) throw new GatewayError("Stripe did not return a checkout URL", false);
    return {
      sessionId: session.id,
      url: session.url,
      expiresAt: session.expires_at ? new Date(session.expires_at * 1000) : null,
    };
  }

  async getCheckout(creds: GatewayCredentials, sessionId: string): Promise<CheckoutState> {
    const s = await this.call<StripeSession>(
      creds,
      "GET",
      `/v1/checkout/sessions/${encodeURIComponent(sessionId)}`,
      { expand: ["payment_intent"] },
    );
    const pi = typeof s.payment_intent === "object" && s.payment_intent ? s.payment_intent : null;
    const paymentId = pi?.id ?? (typeof s.payment_intent === "string" ? s.payment_intent : null);
    let status: CheckoutState["status"];
    if (s.status === "expired") status = "expired";
    else if (s.status === "complete" && s.payment_status === "paid") status = "succeeded";
    else if (s.status === "complete")
      // Completed but unpaid: a delayed method (bank debit) still settling, or one that failed.
      status = pi && ["requires_payment_method", "canceled"].includes(pi.status) ? "failed" : "processing";
    else status = "open";
    const err = pi?.last_payment_error;
    return {
      sessionId: s.id,
      status,
      attemptId: s.client_reference_id ?? s.metadata?.attempt_id ?? null,
      amountMinor: s.amount_total === null ? null : String(s.amount_total),
      currency: s.currency ? s.currency.toUpperCase() : null,
      paymentId,
      failureCode: err?.decline_code ?? err?.code ?? null,
      failureMessage: err?.message ?? null,
      livemode: s.livemode,
    };
  }

  async expireCheckout(creds: GatewayCredentials, sessionId: string) {
    try {
      await this.call(creds, "POST", `/v1/checkout/sessions/${encodeURIComponent(sessionId)}/expire`);
    } catch (err) {
      // Already complete or expired: nothing to stop.
      if (!(err instanceof GatewayError) || err.status !== 400) throw err;
    }
  }

  async refund(
    creds: GatewayCredentials,
    req: { paymentId: string; amountMinor: string; currency: string; idempotencyKey: string; reason: string },
  ): Promise<RefundResult> {
    const r = await this.call<{ id: string; status: string }>(
      creds,
      "POST",
      "/v1/refunds",
      {
        payment_intent: req.paymentId,
        amount: req.amountMinor,
        reason: "requested_by_customer",
        metadata: { reason: req.reason.slice(0, 500) },
      },
      `refund-${req.idempotencyKey}`,
    );
    const status =
      r.status === "succeeded"
        ? "succeeded"
        : ["failed", "canceled"].includes(r.status)
          ? "failed"
          : "pending";
    return { refundId: r.id, status };
  }

  verifyWebhook(
    rawBody: string,
    headers: Record<string, string | string[] | undefined>,
    webhookSecret: string,
    now: Date,
  ): VerifiedEvent {
    const header = headers["stripe-signature"];
    if (typeof header !== "string") throw new WebhookSignatureError("Missing Stripe-Signature header");
    let timestamp: number | null = null;
    const signatures: string[] = [];
    for (const part of header.split(",")) {
      const [k, v] = part.split("=", 2);
      if (k === "t" && v && /^\d+$/.test(v)) timestamp = Number(v);
      if (k === "v1" && v) signatures.push(v);
    }
    if (timestamp === null || !signatures.length)
      throw new WebhookSignatureError("Malformed Stripe-Signature header");
    if (Math.abs(now.getTime() / 1000 - timestamp) > TOLERANCE_SECONDS)
      throw new WebhookSignatureError("Webhook timestamp is outside the tolerance");
    const expected = createHmac("sha256", webhookSecret).update(`${timestamp}.${rawBody}`, "utf8").digest();
    const ok = signatures.some((sig) => {
      if (!/^[0-9a-f]{64}$/.test(sig)) return false;
      return timingSafeEqual(Buffer.from(sig, "hex"), expected);
    });
    if (!ok) throw new WebhookSignatureError("Webhook signature does not match");
    let event: {
      id?: string;
      type?: string;
      livemode?: boolean;
      data?: { object?: { id?: string; object?: string } };
    };
    try {
      event = JSON.parse(rawBody);
    } catch {
      throw new WebhookSignatureError("Webhook body is not JSON");
    }
    if (typeof event.id !== "string" || typeof event.type !== "string")
      throw new WebhookSignatureError("Webhook body is not a Stripe event");
    const obj = event.data?.object;
    return {
      id: event.id,
      type: event.type,
      livemode: event.livemode === true,
      sessionId: obj?.object === "checkout.session" && obj.id ? obj.id : null,
      objectId: obj?.id ?? null,
      payload: event,
    };
  }
}

/** Sign a payload the way Stripe does (used by tests and the local gateway stand-in). */
export function stripeSignature(rawBody: string, secret: string, timestamp: number): string {
  const sig = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`, "utf8").digest("hex");
  return `t=${timestamp},v1=${sig}`;
}
