/**
 * Provider-independent payment gateway contract (spec Module K). Billing code talks only to this
 * interface; each provider (Stripe, Razorpay) is an adapter in ../infrastructure. Amounts cross the
 * boundary as integer minor units in strings ("118000" = ₹1,180.00), never as floats.
 *
 * Trust rule: an invoice is settled only from `getCheckout`, which reads the gateway's own record.
 * A webhook says "look again"; a browser redirect says nothing at all.
 */
export type Provider = "stripe" | "razorpay";

export interface GatewayCredentials {
  secretKey: string;
  /** Stripe publishable key / Razorpay key id. */
  publicKey?: string | null;
  webhookSecret?: string | null;
}

export interface CheckoutRequest {
  /** Our attempt id: sent as the gateway's reference and idempotency key. */
  attemptId: string;
  amountMinor: string;
  currency: string;
  description: string;
  invoiceNumber: string;
  customerEmail?: string | null;
  customerName?: string | null;
  successUrl: string;
  cancelUrl: string;
  expiresAt: Date;
  metadata: Record<string, string>;
}

export interface CheckoutCreated {
  sessionId: string;
  url: string;
  expiresAt: Date | null;
}

/** The gateway's view of one checkout, normalised. */
export interface CheckoutState {
  sessionId: string;
  status: "open" | "processing" | "succeeded" | "failed" | "expired";
  /** Our attempt id as echoed back by the gateway (reference / metadata). */
  attemptId: string | null;
  amountMinor: string | null;
  currency: string | null;
  /** Gateway payment id (Stripe PaymentIntent, Razorpay payment) once one exists. */
  paymentId: string | null;
  failureCode?: string | null;
  failureMessage?: string | null;
  livemode: boolean;
}

export interface VerifiedEvent {
  id: string;
  type: string;
  /** null when the provider's events do not say (Razorpay): the read-back decides. */
  livemode: boolean | null;
  /** Checkout session (or payment link) the event is about, if any. */
  sessionId: string | null;
  objectId: string | null;
  payload: unknown;
}

export interface RefundResult {
  refundId: string;
  status: "pending" | "succeeded" | "failed";
}

export interface AccountInfo {
  accountId: string;
  livemode: boolean | null;
}

export interface PaymentGatewayAdapter {
  readonly provider: Provider;
  /** Check that the keys work and return the account they belong to. */
  verifyCredentials(creds: GatewayCredentials): Promise<AccountInfo>;
  createCheckout(creds: GatewayCredentials, req: CheckoutRequest): Promise<CheckoutCreated>;
  getCheckout(creds: GatewayCredentials, sessionId: string): Promise<CheckoutState>;
  /** Stop a checkout from being paid (used when the invoice is settled another way). */
  expireCheckout(creds: GatewayCredentials, sessionId: string): Promise<void>;
  refund(
    creds: GatewayCredentials,
    req: { paymentId: string; amountMinor: string; currency: string; idempotencyKey: string; reason: string },
  ): Promise<RefundResult>;
  /**
   * Verify a webhook's signature over the exact raw body and parse it. Throws WebhookSignatureError
   * when the signature, secret or timestamp does not check out.
   */
  verifyWebhook(
    rawBody: string,
    headers: Record<string, string | string[] | undefined>,
    webhookSecret: string,
    now: Date,
  ): VerifiedEvent;
  /** Whether the credentials are live (not test) keys. */
  isLive(creds: GatewayCredentials): boolean;
  /** Currencies the provider can charge, or null when it accepts any ISO currency we support. */
  supportsCurrency(currency: string): boolean;
}

export class WebhookSignatureError extends Error {}

/** A gateway call failed. `retryable` is true for network errors, timeouts, 429 and 5xx. */
export class GatewayError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly status?: number,
    readonly gatewayCode?: string,
  ) {
    super(message);
  }
}
