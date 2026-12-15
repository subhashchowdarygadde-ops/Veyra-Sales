import { defineConfig } from "@playwright/test";

/**
 * End-to-end tests run the real API, a real PostgreSQL database and the built web app.
 * E2E_DATABASE_OWNER_URL points at a disposable server; tests/global-setup.ts recreates the DB.
 */
const OWNER = process.env.E2E_DATABASE_OWNER_URL ?? "postgres://postgres@localhost:5432/veyra_sales_e2e";
const app = new URL(OWNER);
app.username = "veyra_app";
app.password = "e2e-app-password";

export default defineConfig({
  testDir: "tests",
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  globalSetup: "./tests/global-setup.ts",
  use: {
    baseURL: "http://localhost:3100",
    // CI uses system Chrome. Elsewhere PLAYWRIGHT_EXECUTABLE_PATH can point at any Chromium build.
    ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH
      ? { launchOptions: { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH } }
      : { channel: process.env.PLAYWRIGHT_CHANNEL ?? "chrome" }),
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  webServer: [
    {
      // Local stand-in for the Stripe API and hosted checkout (apps/api/test/support), never Stripe itself.
      command: "pnpm --filter @veyra-sales/api exec tsx test/support/run-stripe-standin.ts",
      url: "http://127.0.0.1:4200/_control/health",
      reuseExistingServer: false,
      env: { STRIPE_STANDIN_PORT: "4200" },
    },
    {
      // Local stand-in for the Razorpay API and hosted payment link page, never Razorpay itself.
      command: "pnpm --filter @veyra-sales/api exec tsx test/support/run-razorpay-standin.ts",
      url: "http://127.0.0.1:4201/_control/health",
      reuseExistingServer: false,
      env: { RAZORPAY_STANDIN_PORT: "4201" },
    },
    {
      command: "pnpm --filter @veyra-sales/api exec tsx src/server.ts",
      // Playwright starts web servers before globalSetup creates the database, so wait for liveness only.
      url: "http://localhost:4100/health/live",
      reuseExistingServer: false,
      env: {
        NODE_ENV: "test",
        DATABASE_URL: app.toString(),
        API_PORT: "4100",
        API_PUBLIC_URL: "http://localhost:4100",
        WEB_PUBLIC_URL: "http://localhost:3100",
        // Online payments against the local stand-in. Test-only key, not a secret.
        GATEWAY_SECRETS_KEY: "ZTJlLW9ubHktZ2F0ZXdheS1lbmNyeXB0aW9uLWtleSE=",
        STRIPE_API_BASE: "http://127.0.0.1:4200",
        RAZORPAY_API_BASE: "http://127.0.0.1:4201",
        SESSION_SECRET: "e2e-session-secret-e2e-session-secret-0123456789",
        LOG_LEVEL: "warn",
        // Every test browser shares one IP; the per-IP limit is tested in the API suite.
        RATE_LIMIT_PER_MINUTE: "5000",
        // Same for sign-up and sign-in (default 10 a minute); PLT tests the limit itself.
        AUTH_RATE_LIMIT_PER_MINUTE: "200",
      },
    },
    {
      // API_ORIGIN is read when next.config.ts rewrites are built, so build with it.
      command: "npx next build && npx next start -p 3100",
      timeout: 180_000,
      url: "http://localhost:3100/login",
      reuseExistingServer: false,
      env: { API_ORIGIN: "http://localhost:4100" },
    },
  ],
});
