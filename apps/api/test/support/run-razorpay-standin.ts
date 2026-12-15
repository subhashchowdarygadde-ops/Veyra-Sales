import { startRazorpayStandIn } from "./razorpay-standin.js";

/** Runs the Razorpay stand-in for the browser tests (apps/web/playwright.config.ts). Test use only. */
const port = Number(process.env.RAZORPAY_STANDIN_PORT ?? 4201);
await startRazorpayStandIn(port);
console.log(`Razorpay stand-in listening on http://127.0.0.1:${port}`);
