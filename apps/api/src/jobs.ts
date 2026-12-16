import type { FastifyBaseLogger } from "fastify";
import type { AppConfig } from "./config/env.js";
import { onlinePaymentsFor, subscriptionsFor } from "./app.js";
import { AutomationService } from "./modules/automation/index.js";
import { ReminderService } from "./modules/billing/index.js";
import type { Clock } from "./shared/clock.js";
import type { Db } from "./shared/db.js";
import { EmailDeliveryWorker, SmtpTransport } from "./shared/email.js";

/**
 * In-process background jobs: email delivery every 30 seconds (when a transport is configured)
 * scheduled payment reminders once a day, recurring billing, online payment follow-up, and
 * notifications and automation rules every 5 minutes. Safe to run in several instances: email rows are
 * claimed with SKIP LOCKED and each reminder is unique per invoice and offset.
 */
export function startBackgroundJobs(config: AppConfig, db: Db, clock: Clock, log: FastifyBaseLogger) {
  const timers: NodeJS.Timeout[] = [];
  if (config.EMAIL_TRANSPORT === "smtp" && config.SMTP_URL) {
    const worker = new EmailDeliveryWorker(db, new SmtpTransport(config.SMTP_URL), clock, {
      fromAddress: config.EMAIL_FROM,
    });
    let running = false;
    timers.push(
      setInterval(() => {
        if (running) return;
        running = true;
        worker
          .runOnce()
          .then((r) => r.sent + r.failed > 0 && log.info(r, "email delivery"))
          .catch((err) => log.error({ err }, "email delivery failed"))
          .finally(() => (running = false));
      }, 30_000),
    );
  }
  const reminders = new ReminderService(db, clock, config.WEB_PUBLIC_URL);
  let lastDay = "";
  timers.push(
    setInterval(() => {
      const now = clock.now();
      const day = now.toISOString().slice(0, 10);
      if (now.getUTCHours() < config.REMINDER_HOUR_UTC || day === lastDay) return;
      lastDay = day;
      reminders
        .runScheduled()
        .then((r) => log.info(r, "payment reminders"))
        .catch((err) => log.error({ err }, "payment reminders failed"));
    }, 5 * 60_000),
  );
  // Recurring billing: raise due invoices, renewals, expiries and payment requests, every 15 minutes
  // (each organization's "today" is its own timezone's date; a period is invoiced once).
  const subscriptions = subscriptionsFor(config, db, clock);
  let billingRunning = false;
  const runBilling = () => {
    if (billingRunning) return;
    billingRunning = true;
    subscriptions
      .runDue()
      .then((r) => r.subscriptions > 0 && log.info(r, "recurring billing"))
      .catch((err) => log.error({ err }, "recurring billing failed"))
      .finally(() => (billingRunning = false));
  };
  timers.push(setInterval(runBilling, 15 * 60_000));
  // Online payments: retry webhook events that failed and read back checkouts with no news.
  const { online } = onlinePaymentsFor(config, db, clock);
  let gatewayRunning = false;
  timers.push(
    setInterval(() => {
      if (gatewayRunning) return;
      gatewayRunning = true;
      online
        .runPending()
        .then((r) => r.events + r.checkouts + r.errors > 0 && log.info(r, "online payments"))
        .catch((err) => log.error({ err }, "online payments job failed"))
        .finally(() => (gatewayRunning = false));
    }, config.GATEWAY_JOB_INTERVAL_SECONDS * 1000),
  );
  // Notifications and automation rules: new outbox events and scheduled checks, every 5 minutes
  // (events are claimed with SKIP LOCKED; each situation notifies a person once).
  const automation = new AutomationService(db, clock, config.WEB_PUBLIC_URL);
  let automationRunning = false;
  timers.push(
    setInterval(() => {
      if (automationRunning) return;
      automationRunning = true;
      automation
        .runDue()
        .then((r) => r.notifications + r.errors > 0 && log.info(r, "automation"))
        .catch((err) => log.error({ err }, "automation failed"))
        .finally(() => (automationRunning = false));
    }, 5 * 60_000),
  );
  return () => timers.forEach(clearInterval);
}
