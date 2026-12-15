import { z } from "zod";

/**
 * Runtime configuration, validated once at start-up. Every variable is documented in .env.example.
 * Secrets come only from the environment (or the platform's secret manager injecting env vars).
 */
const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().url(),
  API_PORT: z.coerce.number().int().positive().default(4000),
  API_PUBLIC_URL: z.string().url().default("http://localhost:4000"),
  WEB_PUBLIC_URL: z.string().url().default("http://localhost:3000"),
  SESSION_SECRET: z.string().min(32),
  SESSION_TTL_HOURS: z.coerce.number().positive().default(12),
  INVITATION_TTL_HOURS: z.coerce.number().positive().default(72),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(300),
  AUTH_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(10),
  DB_POOL_MAX: z.coerce.number().int().positive().default(10),
  /** none: emails stay queued (shown as "queued" in the app). smtp: delivered through SMTP_URL. */
  EMAIL_TRANSPORT: z.enum(["none", "smtp"]).default("none"),
  /** e.g. smtps://user:pass@email-smtp.ap-south-1.amazonaws.com:465 */
  SMTP_URL: z.string().url().optional(),
  EMAIL_FROM: z.string().email().default("no-reply@example.com"),
  /** Run the email delivery and reminder jobs inside this process. */
  JOBS_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  /** Hour of the day (in UTC) to run scheduled payment reminders. 3:30 UTC = 9:00 IST. */
  REMINDER_HOUR_UTC: z.coerce.number().int().min(0).max(23).default(3),
  /** 32 random bytes, base64. Encrypts payment gateway keys at rest. Required to connect a gateway. */
  GATEWAY_SECRETS_KEY: z.string().optional(),
  /** Gateway API base URLs. Overridden only in tests, which run a local stand-in for the gateway. */
  STRIPE_API_BASE: z.string().url().default("https://api.stripe.com"),
  RAZORPAY_API_BASE: z.string().url().default("https://api.razorpay.com"),
  GATEWAY_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000),
  /** Run webhook retries and checkout status checks every this many seconds (with JOBS_ENABLED). */
  GATEWAY_JOB_INTERVAL_SECONDS: z.coerce.number().int().positive().default(120),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
});

export type AppConfig = z.infer<typeof EnvSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid configuration: ${issues}`);
  }
  if (parsed.data.NODE_ENV === "production" && parsed.data.SESSION_SECRET.startsWith("replace-")) {
    throw new Error("SESSION_SECRET must be set to a real secret in production");
  }
  if (parsed.data.EMAIL_TRANSPORT === "smtp" && !parsed.data.SMTP_URL) {
    throw new Error("SMTP_URL is required when EMAIL_TRANSPORT=smtp");
  }
  if (
    parsed.data.GATEWAY_SECRETS_KEY &&
    Buffer.from(parsed.data.GATEWAY_SECRETS_KEY, "base64").length !== 32
  ) {
    throw new Error("GATEWAY_SECRETS_KEY must be 32 bytes, base64-encoded");
  }
  if (
    parsed.data.NODE_ENV === "production" &&
    (parsed.data.STRIPE_API_BASE !== "https://api.stripe.com" ||
      parsed.data.RAZORPAY_API_BASE !== "https://api.razorpay.com")
  ) {
    throw new Error("Gateway API base URLs cannot be overridden in production");
  }
  return parsed.data;
}
