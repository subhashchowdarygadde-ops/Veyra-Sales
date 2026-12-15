import { startStripeStandIn } from "./stripe-standin.js";

/** Runs the Stripe stand-in for the browser tests (apps/web/playwright.config.ts). Test use only. */
const port = Number(process.env.STRIPE_STANDIN_PORT ?? 4200);
await startStripeStandIn(port);
console.log(`Stripe stand-in listening on http://127.0.0.1:${port}`);
