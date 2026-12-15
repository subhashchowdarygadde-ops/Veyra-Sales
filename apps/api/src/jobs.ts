import type { FastifyBaseLogger } from "fastify";
import type { AppConfig } from "./config/env.js";
import { ReminderService } from "./modules/billing/index.js";
import type { Clock } from "./shared/clock.js";
import type { Db } from "./shared/db.js";
import { EmailDeliveryWorker, SmtpTransport } from "./shared/email.js";

/**
 * In-process background jobs: email delivery every 30 seconds (when a transport is configured)
 * and scheduled payment reminders once a day. Safe to run in several instances: email rows are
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
  return () => timers.forEach(clearInterval);
}
