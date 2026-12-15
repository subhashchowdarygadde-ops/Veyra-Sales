import type { Tone } from "@/components/ui";

/** Online payments: connected gateways and checkout attempts (API: /payment-gateways, /online-payments). */
export type GatewayProvider = "stripe" | "razorpay";

export interface Gateway {
  id: string;
  provider: GatewayProvider;
  provider_label: string;
  mode: "test" | "live";
  status: "active" | "disabled";
  public_key: string | null;
  secret_key_hint: string;
  has_webhook_secret: boolean;
  webhook_url: string;
  account_id: string | null;
  verified_at: string | null;
  ready: boolean;
}

export interface GatewayList {
  configured: boolean;
  available_providers: { provider: GatewayProvider; label: string }[];
  gateways: Gateway[];
}

export type AttemptStatus = "open" | "processing" | "succeeded" | "failed" | "expired" | "cancelled";

export interface OnlineAttempt {
  id: string;
  provider: GatewayProvider;
  invoice_id: string;
  invoice_number: string;
  company_id: string;
  company_name: string;
  amount: string;
  currency: string;
  status: AttemptStatus;
  provider_session_id: string | null;
  provider_payment_id: string | null;
  amount_received: string | null;
  needs_review: boolean;
  review_reason: string | null;
  failure_code: string | null;
  failure_message: string | null;
  payment_id: string | null;
  payment_number: string | null;
  initiated_by: "customer" | "user";
  last_checked_at: string | null;
  completed_at: string | null;
  created_at: string;
}

export const ATTEMPT_STATUS: Record<AttemptStatus, { label: string; tone: Tone }> = {
  open: { label: "Awaiting payment", tone: "neutral" },
  processing: { label: "Being confirmed", tone: "warning" },
  succeeded: { label: "Paid", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
  expired: { label: "Expired", tone: "neutral" },
  cancelled: { label: "Cancelled", tone: "neutral" },
};

/** Events the seller subscribes to in the gateway's dashboard. */
export const WEBHOOK_EVENTS: Record<GatewayProvider, string[]> = {
  stripe: [
    "checkout.session.completed",
    "checkout.session.async_payment_succeeded",
    "checkout.session.async_payment_failed",
    "checkout.session.expired",
  ],
  razorpay: ["payment_link.paid", "payment_link.expired", "payment_link.cancelled"],
};

export interface PayOptions {
  available: boolean;
  provider: GatewayProvider | null;
  provider_label: string | null;
  test_mode: boolean;
  amount: string;
  currency: string;
  processing: { id: string; status: AttemptStatus; amount: string; currency: string } | null;
}
