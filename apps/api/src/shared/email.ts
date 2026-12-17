import nodemailer from "nodemailer";
import type { Clock } from "./clock.js";
import { withoutTenant, type Db, type Tx } from "./db.js";
import { newId } from "./ids.js";

/**
 * Email delivery. Business actions only ever insert into `email_messages` (in the same transaction
 * as the action); this worker delivers them afterwards with retries. The transport is an adapter:
 * SMTP covers Amazon SES (ap-south-1), Zoho, Google Workspace, Postmark and most providers.
 */
export interface OutgoingEmail {
  from: string;
  to: string[];
  cc: string[];
  replyTo: string | null;
  subject: string;
  text: string;
  /** Optional HTML part; the text part is always sent too. */
  html?: string | null;
}

export interface EmailTransport {
  readonly name: string;
  send(message: OutgoingEmail): Promise<void>;
}

export class SmtpTransport implements EmailTransport {
  readonly name = "smtp";
  private readonly transporter: ReturnType<typeof nodemailer.createTransport>;
  constructor(url: string) {
    this.transporter = nodemailer.createTransport(url);
  }
  async send(m: OutgoingEmail) {
    await this.transporter.sendMail({
      from: m.from,
      to: m.to,
      cc: m.cc.length ? m.cc : undefined,
      replyTo: m.replyTo ?? undefined,
      subject: m.subject,
      text: m.text,
      html: m.html ?? undefined,
    });
  }
}

export interface DeliveryOptions {
  /** Sender address, e.g. "billing@veyrasales.in"; the display name is the organization's. */
  fromAddress: string;
  batchSize?: number;
  maxAttempts?: number;
}

/** Backoff after a failed attempt: 1, 5, 30, 120 minutes, then 6 hours. */
const RETRY_MINUTES = [1, 5, 30, 120, 360];

const quoteName = (name: string) => `"${name.replace(/["\\\r\n]/g, "")}"`;

export class EmailDeliveryWorker {
  constructor(
    private readonly db: Db,
    private readonly transport: EmailTransport,
    private readonly clock: Clock,
    private readonly options: DeliveryOptions,
  ) {}

  /** Deliver one batch. Returns how many were sent and how many failed this round. */
  async runOnce(): Promise<{ sent: number; failed: number }> {
    const now = this.clock.now();
    const batch = await withoutTenant(this.db, async (tx) => {
      await tx.query("SELECT app_requeue_stale_email($1)", [new Date(now.getTime() - 15 * 60_000)]);
      const { rows } = await tx.query<{
        id: string;
        from_name: string;
        to_addresses: string[];
        cc_addresses: string[];
        reply_to: string | null;
        subject: string;
        body_text: string;
        body_html: string | null;
        attempts: number;
      }>("SELECT * FROM app_claim_email_messages($1, $2)", [this.options.batchSize ?? 20, now]);
      return rows;
    });
    let sent = 0;
    let failed = 0;
    for (const m of batch) {
      let error: string | null = null;
      try {
        await this.transport.send({
          from: `${quoteName(m.from_name)} <${this.options.fromAddress}>`,
          to: m.to_addresses,
          cc: m.cc_addresses,
          replyTo: m.reply_to,
          subject: m.subject,
          text: m.body_text,
          html: m.body_html,
        });
        sent++;
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
        failed++;
      }
      const maxAttempts = this.options.maxAttempts ?? RETRY_MINUTES.length + 1;
      const retryAt =
        error && m.attempts < maxAttempts
          ? new Date(
              now.getTime() + RETRY_MINUTES[Math.min(m.attempts - 1, RETRY_MINUTES.length - 1)]! * 60_000,
            )
          : null;
      await withoutTenant(this.db, (tx) =>
        tx.query("SELECT app_finish_email_message($1, $2, $3, $4, $5)", [m.id, !error, error, retryAt, now]),
      );
    }
    return { sent, failed };
  }
}

/**
 * Queue an email that belongs to no organization (password reset, account lockout notice). It is
 * delivered by the same worker, from "VEYRA Sales", and no organization can read it.
 */
export async function queueSystemEmail(
  tx: Tx,
  m: { to: string; subject: string; body: string; relatedType: string; relatedId: string },
): Promise<string> {
  const id = newId();
  await tx.query("SELECT app_queue_system_email($1, $2, $3, $4, $5, $6)", [
    id,
    m.to,
    m.subject,
    m.body,
    m.relatedType,
    m.relatedId,
  ]);
  return id;
}
