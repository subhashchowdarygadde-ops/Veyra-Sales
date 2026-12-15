/** Public API of the online payments module (gateway adapters, checkout, webhooks, reconciliation). */
export { GatewayService } from "./application/gateway-service.js";
export { OnlinePaymentService } from "./application/online-payment-service.js";
export { StripeAdapter, stripeSignature, STRIPE_API_VERSION } from "./infrastructure/stripe.js";
export { RazorpayAdapter, razorpaySignature } from "./infrastructure/razorpay.js";
export { gatewayRoutes, webhookRoutes } from "./presentation/routes.js";
export type { PaymentGatewayAdapter, Provider } from "./domain/adapter.js";
export type { Adapters } from "./application/gateway-common.js";
