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
import { gatewayFetch } from "./http.js";

/**
 * Razorpay adapter: hosted Payment Links (standard, not UPI-only), read back by id, cancelled when
 * no longer needed, refunds against the captured payment, and signed webhooks.
 * API: https://razorpay.com/docs/api/payments/payment-links/ (Basic auth: key id + key secret).
 * Webhooks: header `X-Razorpay-Signature` = hex HMAC-SHA256 of the raw body with the webhook secret;
 * `X-Razorpay-Event-Id` identifies the event for duplicate detection. Razorpay events carry no
 * timestamp in the signature, so replays are absorbed by the event-id inbox and by the read-back
 * (a replayed event can only make us look again at the gateway's current state).
 */
interface RazorpayLink {
  id: string;
  short_url: string;
  status: "created" | "partially_paid" | "paid" | "expired" | "cancelled";
  amount: number;
  amount_paid: number;
  currency: string;
  reference_id: string | null;
  expire_by: number | null;
  notes: Record<string, string> | null;
  payments: { payment_id: string; amount: number; status: string }[] | null;
}

export class RazorpayAdapter implements PaymentGatewayAdapter {
  readonly provider = "razorpay" as const;

  constructor(
    private readonly apiBase: string,
    private readonly timeoutMs: number,
  ) {}

  private async call<T>(
    creds: GatewayCredentials,
    method: "GET" | "POST",
    path: string,
    body?: unknown,
  ): Promise<T> {
    if (!creds.publicKey)
      throw new GatewayError("The Razorpay key id is missing", false, 400, "invalid_api_key");
    const auth = Buffer.from(`${creds.publicKey}:${creds.secretKey}`).toString("base64");
    return gatewayFetch<T>(
      {
        method,
        url: `${this.apiBase}${path}`,
        headers: {
          Authorization: `Basic ${auth}`,
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        timeoutMs: this.timeoutMs,
      },
      (status, b) => {
        const e = (b as { error?: { code?: string; description?: string; reason?: string } } | null)?.error;
        if (status === 401)
          return { message: "Razorpay rejected the key id or key secret", code: "invalid_api_key" };
        return { message: e?.description ?? `Razorpay returned HTTP ${status}`, code: e?.reason ?? e?.code };
      },
    );
  }

  isLive(creds: GatewayCredentials) {
    return /^rzp_live_/.test(creds.publicKey ?? "");
  }

  supportsCurrency() {
    return true;
  }

  async verifyCredentials(creds: GatewayCredentials): Promise<AccountInfo> {
    if (!/^rzp_(test|live)_[A-Za-z0-9]{8,}$/.test(creds.publicKey ?? ""))
      throw new GatewayError(
        "Enter the Razorpay key id (rzp_test_… or rzp_live_…)",
        false,
        400,
        "invalid_key_id",
      );
    if (!/^[A-Za-z0-9]{16,}$/.test(creds.secretKey))
      throw new GatewayError("This does not look like a Razorpay key secret", false, 400, "invalid_api_key");
    await this.call<{ payment_links?: unknown[] }>(creds, "GET", "/v1/payment_links?count=1");
    // Razorpay does not expose the merchant id to API keys; the key id identifies the account.
    return { accountId: creds.publicKey!, livemode: this.isLive(creds) };
  }

  async createCheckout(creds: GatewayCredentials, req: CheckoutRequest): Promise<CheckoutCreated> {
    // Razorpay wants expire_by at least 15 minutes ahead; our checkouts live 60 minutes.
    const expireBy = Math.floor(req.expiresAt.getTime() / 1000);
    const link = await this.call<RazorpayLink>(creds, "POST", "/v1/payment_links", {
      amount: Number(req.amountMinor),
      currency: req.currency,
      accept_partial: false,
      upi_link: false,
      reference_id: req.attemptId,
      description: req.description.slice(0, 2048),
      customer: {
        ...(req.customerName ? { name: req.customerName.slice(0, 100) } : {}),
        ...(req.customerEmail ? { email: req.customerEmail } : {}),
      },
      notify: { sms: false, email: false },
      reminder_enable: false,
      notes: Object.fromEntries(
        Object.entries(req.metadata)
          .slice(0, 15)
          .map(([k, v]) => [k, v.slice(0, 256)]),
      ),
      callback_url: req.successUrl,
      callback_method: "get",
      expire_by: expireBy,
    });
    return {
      sessionId: link.id,
      url: link.short_url,
      expiresAt: link.expire_by ? new Date(link.expire_by * 1000) : null,
    };
  }

  async getCheckout(creds: GatewayCredentials, sessionId: string): Promise<CheckoutState> {
    const l = await this.call<RazorpayLink>(
      creds,
      "GET",
      `/v1/payment_links/${encodeURIComponent(sessionId)}`,
    );
    const captured = (l.payments ?? []).filter((p) => p.status === "captured");
    let status: CheckoutState["status"];
    if (l.status === "paid") status = "succeeded";
    else if (l.status === "expired" || l.status === "cancelled")
      status = captured.length ? "succeeded" : "expired";
    else if (l.status === "partially_paid") status = "processing";
    else status = "open";
    return {
      sessionId: l.id,
      status,
      attemptId: l.reference_id ?? l.notes?.attempt_id ?? null,
      amountMinor: status === "succeeded" ? String(l.amount_paid) : String(l.amount),
      currency: l.currency,
      paymentId:
        captured.length === 1
          ? captured[0]!.payment_id
          : captured.length
            ? captured.map((p) => p.payment_id).join(",")
            : null,
      failureCode: null,
      failureMessage: null,
      livemode: this.isLive(creds),
    };
  }

  async expireCheckout(creds: GatewayCredentials, sessionId: string) {
    try {
      await this.call(creds, "POST", `/v1/payment_links/${encodeURIComponent(sessionId)}/cancel`, {});
    } catch (err) {
      // Already paid, expired or cancelled.
      if (!(err instanceof GatewayError) || err.status !== 400) throw err;
    }
  }

  async refund(
    creds: GatewayCredentials,
    req: { paymentId: string; amountMinor: string; currency: string; idempotencyKey: string; reason: string },
  ): Promise<RefundResult> {
    if (req.paymentId.includes(","))
      throw new GatewayError(
        "This payment was collected in several parts; refund it from the Razorpay dashboard",
        false,
        400,
      );
    const r = await this.call<{ id: string; status: string }>(
      creds,
      "POST",
      `/v1/payments/${encodeURIComponent(req.paymentId)}/refund`,
      {
        amount: Number(req.amountMinor),
        // Razorpay keeps receipts unique per refund; it also lets support find our request.
        receipt: req.idempotencyKey.slice(0, 40),
        notes: { reason: req.reason.slice(0, 256) },
      },
    );
    return {
      refundId: r.id,
      status: r.status === "processed" ? "succeeded" : r.status === "failed" ? "failed" : "pending",
    };
  }

  verifyWebhook(
    rawBody: string,
    headers: Record<string, string | string[] | undefined>,
    webhookSecret: string,
  ): VerifiedEvent {
    const sig = headers["x-razorpay-signature"];
    if (typeof sig !== "string" || !/^[0-9a-f]{64}$/.test(sig))
      throw new WebhookSignatureError("Missing or malformed X-Razorpay-Signature");
    const expected = createHmac("sha256", webhookSecret).update(rawBody, "utf8").digest();
    if (!timingSafeEqual(Buffer.from(sig, "hex"), expected))
      throw new WebhookSignatureError("Webhook signature does not match");
    let event: {
      event?: string;
      payload?: { payment_link?: { entity?: { id?: string } }; payment?: { entity?: { id?: string } } };
    };
    try {
      event = JSON.parse(rawBody);
    } catch {
      throw new WebhookSignatureError("Webhook body is not JSON");
    }
    const eventId = headers["x-razorpay-event-id"];
    if (typeof event.event !== "string")
      throw new WebhookSignatureError("Webhook body is not a Razorpay event");
    const linkId = event.payload?.payment_link?.entity?.id ?? null;
    const paymentId = event.payload?.payment?.entity?.id ?? null;
    return {
      // Without the header (older integrations) the body hash still identifies a repeated delivery.
      id: typeof eventId === "string" && eventId ? eventId : `body_${expected.toString("hex").slice(0, 40)}`,
      type: event.event,
      livemode: null,
      sessionId: linkId,
      objectId: linkId ?? paymentId,
      payload: event,
    };
  }
}

/** Sign a payload the way Razorpay does (tests and the local stand-in). */
export function razorpaySignature(rawBody: string, secret: string): string {
  return createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
}
