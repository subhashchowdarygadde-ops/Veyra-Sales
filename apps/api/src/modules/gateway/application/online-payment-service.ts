import { Decimal } from "@veyra-sales/money";
import type { Clock } from "../../../shared/clock.js";
import { writeAudit } from "../../../shared/audit.js";
import { actorUserId, systemContext, type RequestContext } from "../../../shared/context.js";
import { isUniqueViolation, withTenant, withoutTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { withIdempotency } from "../../../shared/idempotency.js";
import { enqueueEvent } from "../../../shared/outbox.js";
import {
  amountIn,
  billingEmailFor,
  findInvoiceShare,
  loadInvoice,
  publicInvoiceUrl,
  recordPaymentTx,
} from "../../billing/index.js";
import { orgToday } from "../../catalogue/index.js";
import { loadGrants } from "../../organization/index.js";
import { recordDocEvent } from "../../sales/index.js";
import { GatewayError, WebhookSignatureError, type CheckoutState, type Provider } from "../domain/adapter.js";
import { readyGatewayFor } from "./gateway-service.js";
import {
  PROVIDER_LABEL,
  adapterFor,
  credentialsOf,
  fromMinor,
  loadGateway,
  nextRetry,
  toMinor,
  type Adapters,
} from "./gateway-common.js";
import type { SecretBox } from "../../../shared/secrets.js";

type AttemptStatus = "open" | "processing" | "succeeded" | "failed" | "expired" | "cancelled";

interface AttemptRow {
  id: string;
  organization_id: string;
  gateway_id: string;
  provider: Provider;
  invoice_id: string;
  company_id: string;
  amount: string;
  currency: string;
  status: AttemptStatus;
  provider_session_id: string | null;
  provider_payment_id: string | null;
  checkout_url: string | null;
  expires_at: Date | null;
  payment_id: string | null;
  needs_review: boolean;
  created_at: Date;
}

const ATTEMPT_COLUMNS = `a.id, a.gateway_id, a.provider, a.invoice_id, i.number AS invoice_number, a.company_id,
  co.name AS company_name, a.amount::text, a.currency, a.status, a.provider_session_id, a.provider_payment_id,
  a.expires_at, a.amount_received::text, a.needs_review, a.review_reason, a.failure_code, a.failure_message,
  a.payment_id, p.number AS payment_number, a.initiated_by, a.last_checked_at, a.completed_at, a.created_at`;
const ATTEMPT_FROM = `online_payment_attempts a JOIN invoices i ON i.id = a.invoice_id
  JOIN companies co ON co.id = a.company_id LEFT JOIN payments p ON p.id = a.payment_id`;

/** Checkouts last an hour; a still-open one is reused while it has at least 10 minutes left. */
const CHECKOUT_TTL_MS = 60 * 60_000;
const REUSE_MARGIN_MS = 10 * 60_000;
/** Open checkouts with no news for this long are read back from the gateway by the job. */
const STALE_MS = 10 * 60_000;

export interface ListAttemptsQuery {
  status?: AttemptStatus;
  needs_review?: boolean;
  invoice_id?: string;
  limit: number;
}

/**
 * Online payments (spec Module K): hosted checkout for an invoice, signed webhooks, reconciliation
 * from the gateway's own record, retries, and gateway refunds.
 *
 * Settlement rule: money is recorded only in `settle`, from `adapter.getCheckout` (the gateway API),
 * never from the browser coming back to the success page. Every path that learns something (webhook,
 * return page, background job, staff "check status") ends in the same `reconcile`, which locks the
 * attempt row, so concurrent and repeated deliveries record the payment once.
 */
export class OnlinePaymentService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly box: SecretBox | null,
    private readonly adapters: Adapters,
    private readonly webPublicUrl: string,
  ) {}

  // ------------------------------------------------------------------ starting a checkout
  /** What the customer's invoice page can offer: pay online or not, and why not. */
  async publicOptions(token: string) {
    const { orgId, invoiceId } = await findInvoiceShare(this.db, this.clock.now(), token);
    return withTenant(this.db, orgId, async (tx) => {
      const today = await orgToday(tx, this.clock.now());
      const inv = await loadInvoice(tx, invoiceId, today);
      const gateway = this.box ? await readyGatewayFor(tx, this.adapters, inv.currency) : null;
      const open =
        ["issued", "partially_paid"].includes(inv.status) && new Decimal(inv.balance_due).greaterThan(0);
      const { rows: pending } = await tx.query(
        `SELECT id, status, amount::text, currency, created_at FROM online_payment_attempts
          WHERE invoice_id = $1 AND status = 'processing' ORDER BY created_at DESC LIMIT 1`,
        [invoiceId],
      );
      return {
        available: !!gateway && open,
        provider: gateway?.provider ?? null,
        provider_label: gateway ? PROVIDER_LABEL[gateway.provider] : null,
        test_mode: gateway?.mode === "test",
        amount: inv.balance_due,
        currency: inv.currency,
        processing: pending[0] ?? null,
      };
    });
  }

  /** The customer pays the invoice's balance on the gateway's hosted page. */
  async startPublic(token: string) {
    const { orgId, invoiceId } = await findInvoiceShare(this.db, this.clock.now(), token);
    const returnUrl = publicInvoiceUrl(this.webPublicUrl, token);
    return this.start(orgId, invoiceId, { initiatedBy: "customer", returnUrl, ctx: null });
  }

  /** Staff create a payment link for the invoice's balance (to send or open for the customer). */
  async startForUser(ctx: RequestContext, invoiceId: string) {
    await withTenant(this.db, ctx.orgId, async (tx) =>
      (await loadGrants(tx, ctx.memberId)).require("payment:record"),
    );
    return this.start(ctx.orgId, invoiceId, {
      initiatedBy: "user",
      returnUrl: `${this.webPublicUrl}/invoices/${invoiceId}`,
      ctx,
    });
  }

  private async start(
    orgId: string,
    invoiceId: string,
    opts: { initiatedBy: "customer" | "user"; returnUrl: string; ctx: RequestContext | null },
  ) {
    if (!this.box)
      throw new AppError("gateway_not_configured", "Online payment is not available for this invoice");
    const now = this.clock.now();
    // 1. Reserve the attempt while holding the invoice lock, so two clicks cannot open two checkouts.
    const reserved = await withTenant(this.db, orgId, async (tx) => {
      const today = await orgToday(tx, now);
      const inv = await loadInvoice(tx, invoiceId, today, true);
      if (!["issued", "partially_paid"].includes(inv.status) || !new Decimal(inv.balance_due).greaterThan(0))
        throw new AppError("invalid_state_transition", "This invoice has nothing left to pay");
      const gateway = await readyGatewayFor(tx, this.adapters, inv.currency);
      if (!gateway)
        throw new AppError("validation_failed", "Online payment is not available for this invoice");
      const { rows: reuse } = await tx.query<AttemptRow>(
        `SELECT * FROM online_payment_attempts WHERE invoice_id = $1 AND status = 'open' AND gateway_id = $2
            AND amount = $3 AND checkout_url IS NOT NULL AND expires_at > $4
          ORDER BY created_at DESC LIMIT 1`,
        [invoiceId, gateway.id, inv.balance_due, new Date(now.getTime() + REUSE_MARGIN_MS)],
      );
      if (reuse[0]) return { reused: reuse[0], gateway, inv };
      const { rows: processing } = await tx.query(
        "SELECT 1 FROM online_payment_attempts WHERE invoice_id = $1 AND status = 'processing'",
        [invoiceId],
      );
      if (processing.length)
        throw new AppError(
          "invalid_state_transition",
          "A payment for this invoice is still being confirmed by the bank. Please check back later.",
        );
      const id = newId();
      await tx.query(
        `INSERT INTO online_payment_attempts (id, organization_id, gateway_id, provider, invoice_id, company_id, amount,
           currency, initiated_by, initiated_by_user, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          id,
          orgId,
          gateway.id,
          gateway.provider,
          invoiceId,
          inv.company_id,
          inv.balance_due,
          inv.currency,
          opts.initiatedBy,
          opts.ctx ? actorUserId(opts.ctx) : null,
          now,
        ],
      );
      const email = await billingEmailFor(tx, inv);
      const { rows: org } = await tx.query("SELECT display_name FROM organizations WHERE id = $1", [orgId]);
      return { reused: null, gateway, inv, attemptId: id, email, orgName: org[0]!.display_name as string };
    });
    if (reserved.reused)
      return { attempt_id: reserved.reused.id, checkout_url: reserved.reused.checkout_url! };

    // 2. Create the hosted checkout outside the transaction; the attempt id is the idempotency key.
    const attemptId = reserved.attemptId!;
    const adapter = adapterFor(this.adapters, reserved.gateway.provider);
    const sep = opts.returnUrl.includes("?") ? "&" : "?";
    try {
      const created = await adapter.createCheckout(credentialsOf(this.box, reserved.gateway), {
        attemptId,
        amountMinor: toMinor(reserved.inv.balance_due, reserved.inv.currency),
        currency: reserved.inv.currency,
        description: `Invoice ${reserved.inv.number} from ${reserved.orgName}`.slice(0, 250),
        invoiceNumber: reserved.inv.number,
        customerEmail: reserved.email ?? null,
        customerName: reserved.inv.company_name,
        successUrl: `${opts.returnUrl}${sep}payment=${attemptId}`,
        cancelUrl: `${opts.returnUrl}${sep}payment_cancelled=${attemptId}`,
        expiresAt: new Date(now.getTime() + CHECKOUT_TTL_MS),
        metadata: {
          attempt_id: attemptId,
          invoice_id: invoiceId,
          invoice_number: reserved.inv.number,
          organization_id: orgId,
        },
      });
      // 3. Store the session. Audit and history record who started it.
      await withTenant(this.db, orgId, async (tx) => {
        await tx.query(
          `UPDATE online_payment_attempts SET provider_session_id = $2, checkout_url = $3, expires_at = $4 WHERE id = $1`,
          [
            attemptId,
            created.sessionId,
            created.url,
            created.expiresAt ?? new Date(now.getTime() + CHECKOUT_TTL_MS),
          ],
        );
        await recordDocEvent(tx, orgId, {
          documentType: "invoice",
          documentId: invoiceId,
          event: "online_checkout_started",
          actorType: opts.initiatedBy === "customer" ? "customer" : "user",
          actorId: opts.ctx ? actorUserId(opts.ctx) : null,
          note: `${PROVIDER_LABEL[reserved.gateway.provider]} checkout for ${reserved.inv.currency} ${reserved.inv.balance_due}`,
          at: now,
        });
        if (opts.ctx)
          await writeAudit(tx, opts.ctx, {
            action: "online_payment.checkout_created",
            entityType: "invoice",
            entityId: invoiceId,
            changes: {
              attempt_id: attemptId,
              amount: reserved.inv.balance_due,
              currency: reserved.inv.currency,
            },
          });
      });
      return { attempt_id: attemptId, checkout_url: created.url };
    } catch (err) {
      await withTenant(this.db, orgId, (tx) =>
        tx.query(
          `UPDATE online_payment_attempts SET status = 'failed', failure_code = $2, failure_message = $3, completed_at = $4
            WHERE id = $1 AND status = 'open'`,
          [
            attemptId,
            err instanceof GatewayError ? (err.gatewayCode ?? "gateway_error") : "internal_error",
            err instanceof GatewayError ? err.message : "Could not start the checkout",
            this.clock.now(),
          ],
        ),
      );
      if (err instanceof GatewayError)
        throw new AppError(
          err.retryable ? "gateway_unavailable" : "validation_failed",
          err.retryable
            ? "The payment service is not answering. Please try again in a few minutes."
            : err.message,
        );
      throw err;
    }
  }

  // ------------------------------------------------------------------ reconciliation
  /**
   * Read the checkout back from the gateway and apply what it says. Safe to call any number of
   * times, from anywhere: the first call that sees "succeeded" records the payment; the rest see a
   * final attempt and do nothing.
   */
  async reconcile(orgId: string, attemptId: string, requestId: string): Promise<AttemptStatus> {
    const loaded = await withTenant(this.db, orgId, async (tx) => {
      const { rows } = await tx.query<AttemptRow>("SELECT * FROM online_payment_attempts WHERE id = $1", [
        attemptId,
      ]);
      if (!rows[0]) throw notFound("Online payment");
      return { attempt: rows[0], gateway: await loadGateway(tx, rows[0].gateway_id) };
    });
    const { attempt, gateway } = loaded;
    if (!["open", "processing"].includes(attempt.status) || !attempt.provider_session_id)
      return attempt.status;
    const adapter = adapterFor(this.adapters, gateway.provider);
    const creds = credentialsOf(this.box, gateway);
    const state = await adapter.getCheckout(creds, attempt.provider_session_id);
    const result = await withTenant(this.db, orgId, (tx) =>
      this.apply(tx, systemContext(orgId, requestId), attemptId, gateway.mode, state),
    );
    // An open checkout for an invoice that no longer needs it is closed at the gateway.
    if (result === "close") {
      await adapter.expireCheckout(creds, attempt.provider_session_id).catch(() => undefined);
      return "open";
    }
    return result;
  }

  private async apply(
    tx: Tx,
    ctx: RequestContext,
    attemptId: string,
    mode: "test" | "live",
    state: CheckoutState,
  ): Promise<AttemptStatus | "close"> {
    const now = this.clock.now();
    await tx.query("SELECT 1 FROM online_payment_attempts WHERE id = $1 FOR UPDATE", [attemptId]);
    const { rows } = await tx.query<AttemptRow>("SELECT * FROM online_payment_attempts WHERE id = $1", [
      attemptId,
    ]);
    const a = rows[0]!;
    if (!["open", "processing"].includes(a.status)) return a.status;
    await tx.query("UPDATE online_payment_attempts SET last_checked_at = $2 WHERE id = $1", [a.id, now]);
    const flag = async (reason: string) => {
      await tx.query(
        "UPDATE online_payment_attempts SET needs_review = true, review_reason = $2 WHERE id = $1",
        [a.id, reason],
      );
      await writeAudit(tx, ctx, {
        action: "online_payment.flagged",
        entityType: "online_payment_attempt",
        entityId: a.id,
        reason,
      });
    };
    // The gateway's record must be about this attempt, in the gateway's mode.
    if (state.attemptId !== a.id) {
      await flag(`The gateway's checkout ${state.sessionId} does not reference this payment`);
      return a.status;
    }
    if (state.livemode !== (mode === "live")) {
      await flag(
        `The gateway reported a ${state.livemode ? "live" : "test"} checkout for a ${mode} connection`,
      );
      return a.status;
    }
    const finish = async (
      status: AttemptStatus,
      extra: { code?: string | null; message?: string | null } = {},
    ) => {
      await tx.query(
        `UPDATE online_payment_attempts SET status = $2, failure_code = $3, failure_message = $4, completed_at = $5,
           provider_payment_id = coalesce($6, provider_payment_id) WHERE id = $1`,
        [a.id, status, extra.code ?? null, extra.message ?? null, now, state.paymentId],
      );
      await recordDocEvent(tx, ctx.orgId, {
        documentType: "invoice",
        documentId: a.invoice_id,
        event: `online_payment_${status}`,
        actorType: "system",
        note: `${PROVIDER_LABEL[a.provider]} payment of ${a.currency} ${a.amount} ${status}${extra.message ? `: ${extra.message}` : ""}`,
        at: now,
      });
      await writeAudit(tx, ctx, {
        action: `online_payment.${status}`,
        entityType: "online_payment_attempt",
        entityId: a.id,
        changes: {
          invoice_id: a.invoice_id,
          amount: a.amount,
          currency: a.currency,
          failure_code: extra.code ?? null,
        },
      });
    };
    switch (state.status) {
      case "open": {
        if (state.failureMessage)
          await tx.query(
            "UPDATE online_payment_attempts SET failure_code = $2, failure_message = $3 WHERE id = $1",
            [a.id, state.failureCode ?? null, state.failureMessage],
          );
        const today = await orgToday(tx, now);
        const inv = await loadInvoice(tx, a.invoice_id, today);
        const stillDue =
          ["issued", "partially_paid"].includes(inv.status) && new Decimal(inv.balance_due).greaterThan(0);
        return stillDue ? "open" : "close";
      }
      case "processing":
        if (a.status !== "processing") {
          await tx.query(
            "UPDATE online_payment_attempts SET status = 'processing', provider_payment_id = coalesce($2, provider_payment_id) WHERE id = $1",
            [a.id, state.paymentId],
          );
          await recordDocEvent(tx, ctx.orgId, {
            documentType: "invoice",
            documentId: a.invoice_id,
            event: "online_payment_processing",
            actorType: "system",
            note: `${PROVIDER_LABEL[a.provider]} payment of ${a.currency} ${a.amount} is being confirmed by the bank`,
            at: now,
          });
        }
        return "processing";
      case "expired":
        await finish("expired");
        return "expired";
      case "failed":
        await finish("failed", {
          code: state.failureCode,
          message: state.failureMessage ?? "The payment failed",
        });
        return "failed";
      case "succeeded":
        await this.settle(tx, ctx, a, state);
        return "succeeded";
    }
  }

  /** Record the money the gateway confirms and allocate it to the invoice (up to its balance). */
  private async settle(tx: Tx, ctx: RequestContext, a: AttemptRow, state: CheckoutState) {
    const now = this.clock.now();
    if (!state.amountMinor || !state.currency)
      throw new GatewayError("The gateway did not report the amount paid", true);
    const currency = state.currency;
    const received = fromMinor(state.amountMinor, currency);
    const reasons: string[] = [];
    if (currency !== a.currency) reasons.push(`Paid in ${currency}, expected ${a.currency}`);
    else if (!new Decimal(received).equals(a.amount))
      reasons.push(`Received ${currency} ${received}, expected ${a.amount}`);
    const today = await orgToday(tx, now);
    const inv = await loadInvoice(tx, a.invoice_id, today, true);
    let allocate = new Decimal(0);
    if (currency === inv.currency && ["issued", "partially_paid"].includes(inv.status))
      allocate = Decimal.min(new Decimal(received), new Decimal(inv.balance_due));
    if (allocate.lessThan(received))
      reasons.push(
        allocate.isZero()
          ? `Invoice ${inv.number} was already settled or voided; the money is kept as customer credit`
          : `${currency} ${amountIn(new Decimal(received).minus(allocate), currency)} more than the balance; kept as customer credit`,
      );
    const providerPaymentId = state.paymentId ?? state.sessionId;
    let paymentId: string;
    try {
      await tx.query("SAVEPOINT record_payment");
      paymentId = await recordPaymentTx(
        tx,
        ctx,
        now,
        {
          company_id: a.company_id,
          payment_date: today,
          amount: received,
          currency,
          method: "online",
          reference: providerPaymentId,
          notes: `${PROVIDER_LABEL[a.provider]} checkout ${state.sessionId} for invoice ${inv.number}`,
          allocations: allocate.greaterThan(0)
            ? [{ invoice_id: a.invoice_id, amount: amountIn(allocate, currency) }]
            : [],
        },
        { gatewayId: a.gateway_id, providerPaymentId },
      );
      await tx.query("RELEASE SAVEPOINT record_payment");
    } catch (err) {
      if (!isUniqueViolation(err, "payments_provider_payment_uniq")) throw err;
      // The same gateway payment is already recorded (another attempt reported it): link, never double count.
      await tx.query("ROLLBACK TO SAVEPOINT record_payment");
      const { rows } = await tx.query<{ id: string }>(
        "SELECT id FROM payments WHERE gateway_id = $1 AND provider_payment_id = $2",
        [a.gateway_id, providerPaymentId],
      );
      paymentId = rows[0]!.id;
      reasons.push("This gateway payment was already recorded for another checkout");
    }
    await tx.query(
      `UPDATE online_payment_attempts SET status = 'succeeded', payment_id = $2, provider_payment_id = $3,
         amount_received = $4, completed_at = $5, needs_review = $6, review_reason = $7 WHERE id = $1`,
      [
        a.id,
        paymentId,
        providerPaymentId,
        received,
        now,
        reasons.length > 0,
        reasons.length ? reasons.join(". ") : null,
      ],
    );
    await writeAudit(tx, ctx, {
      action: "online_payment.succeeded",
      entityType: "online_payment_attempt",
      entityId: a.id,
      changes: {
        invoice_id: a.invoice_id,
        payment_id: paymentId,
        provider_payment_id: providerPaymentId,
        amount: received,
        currency,
        allocated: amountIn(allocate, currency),
        needs_review: reasons.length > 0,
      },
    });
    await enqueueEvent(tx, ctx, {
      type: "payment.online_succeeded",
      subjectType: "payment",
      subjectId: paymentId,
      data: {
        payment_id: paymentId,
        invoice_id: a.invoice_id,
        amount: received,
        currency,
        provider: a.provider,
      },
    });
  }

  // ------------------------------------------------------------------ webhooks
  /**
   * A gateway calls this with the exact raw body. The signature is checked with the organization's
   * webhook secret before anything is stored; each event id is stored once, so a repeated delivery
   * is acknowledged without doing anything. Processing failures are retried by the job.
   */
  async receiveWebhook(
    provider: Provider,
    pathToken: string,
    rawBody: string,
    headers: Record<string, string | string[] | undefined>,
    requestId: string,
  ) {
    const found = await withoutTenant(this.db, async (tx) => {
      const { rows } = await tx.query<{ organization_id: string; gateway_id: string; provider: Provider }>(
        "SELECT * FROM app_find_gateway_by_webhook($1)",
        [pathToken],
      );
      return rows[0];
    });
    if (!found || found.provider !== provider) throw notFound("Webhook endpoint");
    const orgId = found.organization_id;
    const stored = await withTenant(this.db, orgId, async (tx) => {
      const gateway = await loadGateway(tx, found.gateway_id);
      const creds = credentialsOf(this.box, gateway);
      if (!creds.webhookSecret) throw new AppError("validation_failed", "Webhook signing secret is not set");
      let event;
      try {
        event = adapterFor(this.adapters, provider).verifyWebhook(
          rawBody,
          headers,
          creds.webhookSecret,
          this.clock.now(),
        );
      } catch (err) {
        if (err instanceof WebhookSignatureError) throw new AppError("invalid_signature", err.message);
        throw err;
      }
      const ignored =
        (event.livemode !== null && event.livemode !== (gateway.mode === "live")) || !event.sessionId;
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO gateway_events (id, organization_id, gateway_id, provider, provider_event_id, event_type, object_id,
           livemode, payload, status, processed_at, received_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         ON CONFLICT (organization_id, provider, provider_event_id) DO NOTHING RETURNING id`,
        [
          newId(),
          orgId,
          gateway.id,
          provider,
          event.id,
          event.type,
          event.sessionId ?? event.objectId,
          event.livemode ?? gateway.mode === "live",
          JSON.stringify(event.payload),
          ignored ? "ignored" : "received",
          ignored ? this.clock.now() : null,
          this.clock.now(),
        ],
      );
      return rows[0] ? { id: rows[0].id, ignored } : null;
    });
    if (!stored) return { received: true, duplicate: true };
    if (!stored.ignored) await this.processEvent(orgId, stored.id, requestId);
    return { received: true, duplicate: false };
  }

  /** Apply one stored event; on failure keep it for retry with backoff. */
  async processEvent(orgId: string, eventId: string, requestId: string) {
    const ev = await withTenant(this.db, orgId, async (tx) => {
      const { rows } = await tx.query<{
        id: string;
        object_id: string | null;
        provider: Provider;
        status: string;
        attempts: number;
      }>("SELECT id, object_id, provider, status, attempts FROM gateway_events WHERE id = $1", [eventId]);
      return rows[0];
    });
    if (!ev || !["received", "failed"].includes(ev.status)) return;
    try {
      const attempt = await withTenant(this.db, orgId, async (tx) => {
        const { rows } = await tx.query<{ id: string }>(
          "SELECT id FROM online_payment_attempts WHERE provider = $1 AND provider_session_id = $2",
          [ev.provider, ev.object_id],
        );
        return rows[0];
      });
      if (attempt) await this.reconcile(orgId, attempt.id, requestId);
      await withTenant(this.db, orgId, (tx) =>
        tx.query(
          `UPDATE gateway_events SET status = $2, processed_at = $3, attempts = attempts + 1, last_error = $4,
             next_attempt_at = NULL WHERE id = $1`,
          [
            eventId,
            attempt ? "processed" : "ignored",
            this.clock.now(),
            attempt ? null : "No checkout of this organization matches the event",
          ],
        ),
      );
    } catch (err) {
      const attempts = ev.attempts + 1;
      await withTenant(this.db, orgId, (tx) =>
        tx.query(
          "UPDATE gateway_events SET status = 'failed', attempts = $2, last_error = $3, next_attempt_at = $4 WHERE id = $1",
          [
            eventId,
            attempts,
            err instanceof Error ? err.message.slice(0, 500) : "error",
            nextRetry(attempts, this.clock.now()),
          ],
        ),
      );
    }
  }

  /** Background job: retry due webhook events and read back checkouts that have gone quiet. */
  async runPending(requestId = `job_${newId()}`) {
    const now = this.clock.now();
    const orgs = await withoutTenant(this.db, async (tx) => {
      const { rows } = await tx.query<{ organization_id: string }>(
        "SELECT organization_id FROM app_orgs_with_gateway_work($1, $2)",
        [now, new Date(now.getTime() - STALE_MS)],
      );
      return rows.map((r) => r.organization_id);
    });
    const result = { events: 0, checkouts: 0, errors: 0 };
    for (const orgId of orgs) {
      const work = await withTenant(this.db, orgId, async (tx) => {
        const { rows: events } = await tx.query<{ id: string }>(
          `SELECT id FROM gateway_events WHERE status IN ('received','failed')
              AND (next_attempt_at IS NULL OR next_attempt_at <= $1) AND (status = 'received' OR next_attempt_at IS NOT NULL)
            ORDER BY received_at LIMIT 100`,
          [now],
        );
        const { rows: attempts } = await tx.query<{ id: string }>(
          `SELECT id FROM online_payment_attempts WHERE status IN ('open','processing')
              AND coalesce(last_checked_at, created_at) <= $1 AND provider_session_id IS NOT NULL
            ORDER BY created_at LIMIT 100`,
          [new Date(now.getTime() - STALE_MS)],
        );
        return { events, attempts };
      });
      for (const e of work.events) {
        await this.processEvent(orgId, e.id, requestId);
        result.events++;
      }
      for (const a of work.attempts) {
        try {
          await this.reconcile(orgId, a.id, requestId);
          result.checkouts++;
        } catch {
          result.errors++;
        }
      }
    }
    return result;
  }

  // ------------------------------------------------------------------ customer return page and staff views
  /** The customer is back from the gateway: ask the gateway (not the browser) what happened. */
  async publicStatus(token: string, attemptId: string) {
    const { orgId, invoiceId } = await findInvoiceShare(this.db, this.clock.now(), token);
    const attempt = await withTenant(this.db, orgId, async (tx) => {
      const { rows } = await tx.query<AttemptRow>(
        "SELECT * FROM online_payment_attempts WHERE id = $1 AND invoice_id = $2",
        [attemptId, invoiceId],
      );
      return rows[0];
    });
    if (!attempt) throw notFound("Online payment");
    let status: AttemptStatus = attempt.status;
    try {
      status = await this.reconcile(orgId, attempt.id, `ret_${newId()}`);
    } catch (err) {
      // The gateway did not answer: report what we know; the webhook or the job will finish it.
      if (!(err instanceof GatewayError)) throw err;
    }
    return { status, amount: attempt.amount, currency: attempt.currency };
  }

  async list(ctx: RequestContext, q: ListAttemptsQuery) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("payment:read");
      const params: unknown[] = [];
      const where = ["TRUE"];
      if (q.status) {
        params.push(q.status);
        where.push(`a.status = $${params.length}`);
      }
      if (q.needs_review) where.push("a.needs_review");
      if (q.invoice_id) {
        params.push(q.invoice_id);
        where.push(`a.invoice_id = $${params.length}`);
      }
      params.push(q.limit);
      const { rows } = await tx.query(
        `SELECT ${ATTEMPT_COLUMNS} FROM ${ATTEMPT_FROM} WHERE ${where.join(" AND ")}
          ORDER BY a.created_at DESC LIMIT $${params.length}`,
        params,
      );
      const { rows: events } = await tx.query(
        `SELECT count(*) FILTER (WHERE status = 'failed')::int AS failed_events,
                count(*) FILTER (WHERE status = 'received')::int AS pending_events FROM gateway_events`,
      );
      return { data: rows, summary: events[0] };
    });
  }

  /** Staff "check status now". */
  async refresh(ctx: RequestContext, attemptId: string) {
    await withTenant(this.db, ctx.orgId, async (tx) =>
      (await loadGrants(tx, ctx.memberId)).require("payment:record"),
    );
    await this.reconcile(ctx.orgId, attemptId, ctx.requestId).catch((err) => {
      if (err instanceof GatewayError)
        throw new AppError("gateway_unavailable", `Could not reach the payment gateway: ${err.message}`);
      throw err;
    });
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const { rows } = await tx.query(`SELECT ${ATTEMPT_COLUMNS} FROM ${ATTEMPT_FROM} WHERE a.id = $1`, [
        attemptId,
      ]);
      return rows[0];
    });
  }

  /** Mark a flagged attempt as reviewed, with a note. */
  async resolveReview(ctx: RequestContext, attemptId: string, note: string) {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      (await loadGrants(tx, ctx.memberId)).require("payment:record");
      const { rowCount } = await tx.query(
        "UPDATE online_payment_attempts SET needs_review = false, review_reason = NULL WHERE id = $1 AND needs_review",
        [attemptId],
      );
      if (!rowCount) throw notFound("Flagged online payment");
      await writeAudit(tx, ctx, {
        action: "online_payment.review_resolved",
        entityType: "online_payment_attempt",
        entityId: attemptId,
        reason: note,
      });
      const { rows } = await tx.query(`SELECT ${ATTEMPT_COLUMNS} FROM ${ATTEMPT_FROM} WHERE a.id = $1`, [
        attemptId,
      ]);
      return rows[0];
    });
  }

  // ------------------------------------------------------------------ refunds through the gateway
  /**
   * Refund part of an online payment's unallocated amount back to the customer's card or account.
   * The payment row is locked while the gateway is asked, so two refunds cannot exceed the
   * unallocated amount; the idempotency key makes a retried request return the same gateway refund.
   */
  async refund(
    ctx: RequestContext,
    paymentId: string,
    input: { amount: string; reason: string },
    idempotencyKey: string,
  ) {
    if (!/^[A-Za-z0-9_-]{8,100}$/.test(idempotencyKey))
      throw validation("Idempotency-Key is required", [
        { field: "Idempotency-Key", code: "required", message: "Send a UUID as Idempotency-Key" },
      ]);
    return withTenant(this.db, ctx.orgId, (tx) =>
      withIdempotency(
        tx,
        ctx,
        idempotencyKey,
        { op: "payment.gateway_refund", paymentId, input },
        async () => {
          (await loadGrants(tx, ctx.memberId)).require("payment:reverse");
          await tx.query("SELECT 1 FROM payments WHERE id = $1 FOR UPDATE", [paymentId]);
          const { rows } = await tx.query(
            `SELECT id, number, company_id, currency, status, unallocated::text, payment_date, gateway_id, provider_payment_id
           FROM payments WHERE id = $1`,
            [paymentId],
          );
          const p = rows[0];
          if (!p) throw notFound("Payment");
          if (!p.gateway_id) throw new AppError("validation_failed", "This payment was not collected online");
          if (p.status !== "completed")
            throw new AppError("invalid_state_transition", "A reversed payment cannot be refunded");
          const amount = new Decimal(input.amount);
          if (amount.lessThanOrEqualTo(0) || amount.decimalPlaces() > 3)
            throw validation("Enter an amount", [
              { field: "amount", code: "invalid", message: "Enter an amount" },
            ]);
          if (amount.greaterThan(p.unallocated))
            throw validation("More than the unallocated amount", [
              {
                field: "amount",
                code: "exceeds_available",
                message: `Only ${p.currency} ${p.unallocated} is unallocated. Remove allocations or issue a credit note first.`,
              },
            ]);
          const gateway = await loadGateway(tx, p.gateway_id);
          const adapter = adapterFor(this.adapters, gateway.provider);
          const result = await adapter
            .refund(credentialsOf(this.box, gateway), {
              paymentId: p.provider_payment_id,
              amountMinor: toMinor(amountIn(amount, p.currency), p.currency),
              currency: p.currency,
              idempotencyKey: `${paymentId}-${idempotencyKey}`,
              reason: input.reason,
            })
            .catch((err) => {
              if (err instanceof GatewayError)
                throw new AppError(
                  err.retryable ? "gateway_unavailable" : "validation_failed",
                  `The gateway refused the refund: ${err.message}`,
                );
              throw err;
            });
          if (result.status === "failed")
            throw new AppError("validation_failed", "The gateway could not refund this payment");
          const { rows: already } = await tx.query("SELECT id FROM refunds WHERE provider_refund_id = $1", [
            result.refundId,
          ]);
          if (already[0])
            return {
              refund_id: already[0].id,
              provider_refund_id: result.refundId,
              status: result.status,
              replayed: true,
            };
          const now = this.clock.now();
          const today = await orgToday(tx, now);
          const id = newId();
          const value = amountIn(amount, p.currency);
          await tx.query(
            `INSERT INTO refunds (id, organization_id, company_id, payment_id, refund_date, amount, method, reference, reason,
           created_at, created_by, provider_refund_id)
         VALUES ($1,$2,$3,$4,$5,$6,'online',$7,$8,$9,$10,$7)`,
            [
              id,
              ctx.orgId,
              p.company_id,
              paymentId,
              today < p.payment_date ? p.payment_date : today,
              value,
              result.refundId,
              input.reason,
              now,
              actorUserId(ctx),
            ],
          );
          await tx.query(
            "UPDATE payments SET amount_refunded = amount_refunded + $2, unallocated = unallocated - $2 WHERE id = $1",
            [paymentId, value],
          );
          await recordDocEvent(tx, ctx.orgId, {
            documentType: "payment",
            documentId: paymentId,
            event: "refunded",
            actorType: "user",
            actorId: actorUserId(ctx),
            note: `${p.currency} ${value} refunded through ${PROVIDER_LABEL[gateway.provider]} (${result.refundId}${result.status === "pending" ? ", pending at the gateway" : ""}): ${input.reason}`,
            at: now,
          });
          await writeAudit(tx, ctx, {
            action: "payment.refunded",
            entityType: "payment",
            entityId: paymentId,
            reason: input.reason,
            changes: {
              amount: value,
              currency: p.currency,
              method: "online",
              provider_refund_id: result.refundId,
            },
          });
          return {
            refund_id: id,
            provider_refund_id: result.refundId,
            status: result.status,
            replayed: false,
          };
        },
      ),
    );
  }
}
