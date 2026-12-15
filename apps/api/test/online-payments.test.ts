import { randomBytes } from "node:crypto";
import { gstinCheckCharacter } from "@veyra-sales/money";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GatewayService, OnlinePaymentService, StripeAdapter } from "../src/modules/gateway/index.js";
import { formEncode } from "../src/modules/gateway/infrastructure/http.js";
import { DAY } from "../src/shared/clock.js";
import { withTenant } from "../src/shared/db.js";
import { SecretBox, secretHint } from "../src/shared/secrets.js";
import { addMember, createTestEnv, ownerWithOrg, type TestEnv } from "./helpers.js";
import { startStripeStandIn, type StripeStandIn } from "./support/stripe-standin.js";

/**
 * Online payments (Phase 5a): gateway connection, hosted checkout, signed webhooks, duplicate
 * events, failed and pending payments, reconciliation from the gateway's own record, retries and
 * gateway refunds. The gateway is a local stand-in for the Stripe API (test/support); everything on
 * our side (signature checks, ledger, allocation, database, audit) runs for real.
 * Brief scenarios: "process a successful online payment", "process a failed online payment",
 * "process duplicate payment webhooks".
 */
let env: TestEnv;
let stripe: StripeStandIn;
let apiUrl = "";
const KEY = randomBytes(32).toString("base64");
const NOW = new Date("2026-12-15T06:30:00Z"); // 12:00 IST

beforeAll(async () => {
  stripe = await startStripeStandIn(0, () => env.clock.now());
  env = await createTestEnv("veyra_sales_online_api", {
    WEB_PUBLIC_URL: "https://sales.example.test",
    GATEWAY_SECRETS_KEY: KEY,
    STRIPE_API_BASE: stripe.url,
    SESSION_TTL_HOURS: "4320",
  });
  env.clock.set(NOW);
  await env.app.listen({ port: 0, host: "127.0.0.1" });
  const addr = env.app.server.address();
  apiUrl = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
});
afterAll(async () => {
  await env?.close();
  await stripe?.close();
});

type Body = {
  data: any;
  error?: { code: string; message: string; details: { field?: string; code: string }[] };
};
const body = (res: { json(): unknown }) => res.json() as Body;
type Owner = Awaited<ReturnType<typeof ownerWithOrg>>;
function expectStatus(res: { statusCode: number; body: string }, status: number) {
  if (res.statusCode !== status) throw new Error(`expected ${status}, got ${res.statusCode}: ${res.body}`);
}
const gstin = (state: string, pan: string) => {
  const first14 = `${state}${pan}1Z`;
  return first14 + gstinCheckCharacter(first14);
};
const anon = (method: "GET" | "POST", url: string) => env.app.inject({ method, url: `/api/v1${url}` });

let n = 0;
async function newOrg(): Promise<Owner> {
  const o = await ownerWithOrg(env.app, `online-org-${++n}`);
  expectStatus(
    await o.client.post("/tax-registrations", {
      tax_id: gstin("29", `AAACO${String(3000 + n)}F`),
      legal_name: `Online Test ${n} Pvt Ltd`,
      address_line1: "5 Residency Road",
      city: "Bengaluru",
      postal_code: "560025",
      is_default: true,
    }),
    201,
  );
  return o;
}

/** Connect Stripe with a webhook secret; the stand-in delivers events to the org's webhook URL. */
async function connect(o: Owner, account = `acct_${n}`) {
  const secretKey = `sk_test_${randomBytes(12).toString("hex")}`;
  const webhookSecret = `whsec_${randomBytes(16).toString("hex")}`;
  stripe.keys.set(secretKey, account);
  const res = await o.client.post("/payment-gateways", {
    provider: "stripe",
    secret_key: secretKey,
    public_key: "pk_test_123456789",
    webhook_secret: webhookSecret,
  });
  expectStatus(res, 201);
  const g = body(res).data;
  const path = new URL(g.webhook_url).pathname;
  stripe.registerWebhook(`${apiUrl}${path}`, webhookSecret, account);
  return { gateway: g, secretKey, webhookSecret, account, path };
}

/** An issued invoice for a Karnataka customer, and its customer link token. 10,000 + 18% = 11,800.00. */
async function invoiceWithLink(o: Owner, unitPrice = "10000") {
  const c = body(
    await o.client.post("/companies", {
      name: `${["Kaveri", "Tunga", "Kabini", "Bhadra", "Hemavati", "Netravati"][++n % 6]} ${randomBytes(3).toString("hex")} Traders`,
      region_code: "29",
    }),
  ).data;
  await o.client.post(`/companies/${c.id}/addresses`, {
    kind: "billing",
    line1: "44 Church Street",
    city: "Bengaluru",
    region_code: "29",
    postal_code: "560001",
    country: "IN",
    is_default: true,
  });
  await o.client.post("/contacts", {
    first_name: "Asha",
    last_name: "Rao",
    email: `asha.${n}@customer.test`,
    company_id: c.id,
  });
  const cats = body(await o.client.get("/tax-categories")).data as { id: string; name: string }[];
  const draft = body(
    await o.client.post("/invoices", {
      company_id: c.id,
      payment_terms_days: 15,
      items: [
        {
          name: "Consulting",
          quantity: "1",
          unit_price: unitPrice,
          tax_category_id: cats.find((x) => x.name === "GST 18%")!.id,
        },
      ],
    }),
  ).data;
  const issued = await o.client.post(`/invoices/${draft.id}/issue`, {});
  expectStatus(issued, 200);
  const link = body(await o.client.post(`/invoices/${draft.id}/share-link`, {})).data;
  return { company: c, invoice: body(issued).data.invoice, token: link.share_url.split("/i/")[1] as string };
}

const sessionOf = (checkoutUrl: string) => checkoutUrl.split("/pay/")[1]!;
const invoiceOf = async (o: Owner, id: string) => body(await o.client.get(`/invoices/${id}`)).data;

describe("gateway connection (ONL-GW)", () => {
  it("ONL-GW-001 verifies keys with the gateway, stores them encrypted, never returns them, and needs billing settings permission", async () => {
    const o = await newOrg();
    // A key in the wrong format never reaches the gateway; a rejected key is a field error.
    const bad = await o.client.post("/payment-gateways", {
      provider: "stripe",
      secret_key: "pk_test_notasecret",
    });
    expectStatus(bad, 422);
    expect(body(bad).error!.details[0]).toMatchObject({ field: "secret_key", code: "invalid_api_key" });
    const rejected = await o.client.post("/payment-gateways", {
      provider: "stripe",
      secret_key: "sk_live_abcdefghijklmnop",
    });
    expectStatus(rejected, 422);
    expect(body(rejected).error!.message).toBe("Stripe rejected the API key");

    const { gateway, secretKey, webhookSecret } = await connect(o);
    expect(gateway).toMatchObject({
      provider: "stripe",
      mode: "test",
      status: "active",
      has_webhook_secret: true,
      ready: true,
      account_id: `acct_${n}`,
      secret_key_hint: secretHint(secretKey),
    });
    expect(gateway.webhook_url).toMatch(/\/api\/v1\/webhooks\/stripe\/[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(body(await o.client.get("/payment-gateways")).data)).not.toContain(secretKey);

    // At rest: ciphertext only, bound to this organization.
    const row = await withTenant(
      env.db,
      o.orgId,
      async (tx) => (await tx.query("SELECT * FROM payment_gateways")).rows[0],
    );
    expect(row.secret_key_enc.toString("latin1")).not.toContain(secretKey.slice(8));
    const box = new SecretBox(KEY);
    expect(box.open(row.secret_key_enc, o.orgId)).toBe(secretKey);
    expect(box.open(row.webhook_secret_enc, o.orgId)).toBe(webhookSecret);
    expect(() => box.open(row.secret_key_enc, "00000000-0000-7000-8000-000000000000")).toThrow();

    // Audit: who connected what, without the secrets.
    const audit = body(await o.client.get("/audit-logs?entity_type=payment_gateway")).data;
    const entry = audit.find((a: { action: string }) => a.action === "payment_gateway.connected");
    expect(entry.changes).toMatchObject({
      provider: "stripe",
      mode: "test",
      secret_key: "[redacted]",
      webhook_secret: "[redacted]",
    });
    expect(JSON.stringify(audit)).not.toContain(secretKey);

    // A billing executive can see payments but cannot connect gateways.
    const exec = await addMember(env.app, o, "billing_executive", "Gateway Exec");
    expectStatus(
      await exec.client.post("/payment-gateways", { provider: "stripe", secret_key: secretKey }),
      403,
    );

    // Disabling stops checkouts; the test call re-verifies stored keys.
    expectStatus(await o.client.post(`/payment-gateways/${gateway.id}/test`, {}), 200);
    const off = body(await o.client.patch(`/payment-gateways/${gateway.id}`, { status: "disabled" })).data;
    expect(off.ready).toBe(false);
  });

  it("ONL-GW-002 without GATEWAY_SECRETS_KEY nothing can be connected and invoices offer no online payment", async () => {
    const o = await newOrg();
    const svc = new GatewayService(
      env.db,
      env.clock,
      null,
      { stripe: new StripeAdapter(stripe.url, 2000) },
      apiUrl,
    );
    const ctx = { orgId: o.orgId, userId: "", memberId: "", requestId: "t", ip: null, userAgent: null };
    await expect(
      svc.connect(ctx, { provider: "stripe", secret_key: "sk_test_abcdefghijklmnop" }),
    ).rejects.toMatchObject({
      code: "gateway_not_configured",
    });
    const { token } = await invoiceWithLink(o);
    const online = new OnlinePaymentService(
      env.db,
      env.clock,
      null,
      { stripe: new StripeAdapter(stripe.url, 2000) },
      "https://x.test",
    );
    expect(await online.publicOptions(token)).toMatchObject({ available: false });
  });
});

describe("checkout and webhooks (ONL-PAY)", () => {
  it("ONL-PAY-001 successful online payment: the redirect alone settles nothing; the signed webhook plus the gateway's record does", async () => {
    const o = await newOrg();
    const { invoice, token } = await invoiceWithLink(o);
    // Not offered until a gateway with a webhook secret is connected.
    expect(body(await anon("GET", `/public/invoices/${token}/pay`)).data.available).toBe(false);
    await connect(o);
    expect(body(await anon("GET", `/public/invoices/${token}/pay`)).data).toMatchObject({
      available: true,
      provider: "stripe",
      test_mode: true,
      amount: "11800.00",
      currency: "INR",
    });

    const start = await anon("POST", `/public/invoices/${token}/pay`);
    expectStatus(start, 201);
    const { attempt_id, checkout_url } = body(start).data;
    const session = stripe.sessions.get(sessionOf(checkout_url))!;
    // 11,800.00 INR = 1,180,000 paise; our attempt id is the reference and the idempotency key.
    expect(session).toMatchObject({
      amount_total: 1180000,
      currency: "inr",
      client_reference_id: attempt_id,
    });
    expect(session.metadata).toMatchObject({
      attempt_id,
      invoice_id: invoice.id,
      invoice_number: invoice.number,
    });
    expect(session.success_url).toBe(`https://sales.example.test/i/${token}?payment=${attempt_id}`);
    expect(
      stripe.requests.find((r) => r.path === "/v1/checkout/sessions" && r.method === "POST")!.idempotencyKey,
    ).toBe(`checkout-${attempt_id}`);
    // Clicking Pay again reuses the open checkout instead of opening a second one.
    expect(body(await anon("POST", `/public/invoices/${token}/pay`)).data.attempt_id).toBe(attempt_id);

    // The browser comes back to the success URL before paying (or someone types it): still unpaid.
    expect(body(await anon("GET", `/public/invoices/${token}/pay/${attempt_id}`)).data.status).toBe("open");
    expect((await invoiceOf(o, invoice.id)).status).toBe("issued");

    // The customer pays; Stripe sends the signed event.
    stripe.complete(session.id, "paid");
    expect(await stripe.sendEvent("checkout.session.completed", session.id)).toBe(200);
    const paid = await invoiceOf(o, invoice.id);
    expect(paid).toMatchObject({ status: "paid", amount_paid: "11800.00", balance_due: "0.00" });
    const payments = body(await o.client.get(`/payments?company_id=${invoice.company_id}`)).data;
    expect(payments).toHaveLength(1);
    expect(payments[0]).toMatchObject({
      method: "online",
      amount: "11800.00",
      currency: "INR",
      reference: session.payment_intent,
      recorded_by: null,
      unallocated: "0.00",
    });
    expect(payments[0].number).toMatch(/^RCT\/26-27\/\d{5}$/);
    const attempts = body(await o.client.get(`/online-payments?invoice_id=${invoice.id}`)).data.data;
    expect(attempts[0]).toMatchObject({
      status: "succeeded",
      payment_number: payments[0].number,
      needs_review: false,
    });
    // The return page now reads "succeeded" from our record.
    expect(body(await anon("GET", `/public/invoices/${token}/pay/${attempt_id}`)).data.status).toBe(
      "succeeded",
    );
    // Nothing left to pay: no new checkout.
    expectStatus(await anon("POST", `/public/invoices/${token}/pay`), 409);

    // Audit and history name the system as the actor.
    const audit = body(await o.client.get("/audit-logs?entity_type=online_payment_attempt")).data;
    expect(audit.find((a: { action: string }) => a.action === "online_payment.succeeded")).toMatchObject({
      actor_type: "system",
    });
    const history = body(await o.client.get(`/invoices/${invoice.id}/history`)).data.map(
      (h: { event: string }) => h.event,
    );
    expect(history).toEqual(expect.arrayContaining(["online_checkout_started", "payment_applied"]));
  });

  it("ONL-PAY-002 duplicate webhooks: repeated, overlapping and concurrent deliveries record the payment once", async () => {
    const o = await newOrg();
    const { invoice, token } = await invoiceWithLink(o);
    await connect(o);
    const { checkout_url } = body(await anon("POST", `/public/invoices/${token}/pay`)).data;
    const sid = sessionOf(checkout_url);
    stripe.complete(sid, "paid");
    // Stripe retries the same event id; it also sends other events about the same session.
    const res1 = await stripe.sendEvent("checkout.session.completed", sid, { eventId: "evt_dup_1" });
    const res2 = await stripe.sendEvent("checkout.session.completed", sid, { eventId: "evt_dup_1" });
    expect([res1, res2]).toEqual([200, 200]);
    const statuses = await Promise.all(
      [2, 3, 4, 5, 6].map((i) =>
        stripe.sendEvent("checkout.session.async_payment_succeeded", sid, { eventId: `evt_dup_${i}` }),
      ),
    );
    expect(statuses.every((s) => s === 200)).toBe(true);
    const payments = body(await o.client.get(`/payments?company_id=${invoice.company_id}`)).data;
    expect(payments).toHaveLength(1);
    expect((await invoiceOf(o, invoice.id)).amount_paid).toBe("11800.00");
    const events = await withTenant(
      env.db,
      o.orgId,
      async (tx) =>
        (await tx.query("SELECT provider_event_id, status FROM gateway_events ORDER BY received_at")).rows,
    );
    // evt_dup_1 stored once; every stored event processed (the later ones find a settled attempt).
    expect(events.filter((e) => e.provider_event_id === "evt_dup_1")).toHaveLength(1);
    expect(events).toHaveLength(6);
    expect(events.every((e) => e.status === "processed")).toBe(true);
  });

  it("ONL-PAY-003 failed online payment: a declined card keeps the invoice open; a bank debit that fails later marks the attempt failed", async () => {
    const o = await newOrg();
    const { invoice, token } = await invoiceWithLink(o);
    await connect(o);
    const first = body(await anon("POST", `/public/invoices/${token}/pay`)).data;
    stripe.complete(sessionOf(first.checkout_url), "declined");
    const back = body(await anon("GET", `/public/invoices/${token}/pay/${first.attempt_id}`)).data;
    expect(back.status).toBe("open");
    const declined = body(await o.client.get(`/online-payments?invoice_id=${invoice.id}`)).data.data[0];
    expect(declined).toMatchObject({
      status: "open",
      failure_code: "insufficient_funds",
      failure_message: "Your card has insufficient funds.",
    });
    expect((await invoiceOf(o, invoice.id)).status).toBe("issued");

    // A bank debit: completed but processing, then the bank refuses it.
    stripe.complete(sessionOf(first.checkout_url), "processing");
    await stripe.sendEvent("checkout.session.completed", sessionOf(first.checkout_url));
    expect(body(await anon("GET", `/public/invoices/${token}/pay`)).data.processing).toMatchObject({
      status: "processing",
    });
    expectStatus(await anon("POST", `/public/invoices/${token}/pay`), 409); // no second payment while one is clearing
    stripe.settleAsync(sessionOf(first.checkout_url), false);
    await stripe.sendEvent("checkout.session.async_payment_failed", sessionOf(first.checkout_url));
    const failed = body(await o.client.get(`/online-payments?invoice_id=${invoice.id}`)).data.data[0];
    expect(failed).toMatchObject({ status: "failed", failure_message: "The bank declined the debit." });
    expect(await invoiceOf(o, invoice.id)).toMatchObject({ status: "issued", balance_due: "11800.00" });
    expect(body(await o.client.get(`/payments?company_id=${invoice.company_id}`)).data).toHaveLength(0);
    // The customer can try again.
    const retry = body(await anon("POST", `/public/invoices/${token}/pay`)).data;
    expect(retry.attempt_id).not.toBe(first.attempt_id);
  });

  it("ONL-PAY-004 a delayed bank debit that clears settles the invoice when the gateway says so", async () => {
    const o = await newOrg();
    const { invoice, token } = await invoiceWithLink(o);
    await connect(o);
    const { checkout_url } = body(await anon("POST", `/public/invoices/${token}/pay`)).data;
    const sid = sessionOf(checkout_url);
    stripe.complete(sid, "processing");
    await stripe.sendEvent("checkout.session.completed", sid);
    expect((await invoiceOf(o, invoice.id)).status).toBe("issued");
    stripe.settleAsync(sid, true);
    await stripe.sendEvent("checkout.session.async_payment_succeeded", sid);
    expect((await invoiceOf(o, invoice.id)).status).toBe("paid");
  });
});

describe("webhook security (ONL-SEC)", () => {
  it("ONL-SEC-001 rejects bad, stale and wrong-secret signatures and unknown endpoints, storing nothing", async () => {
    const o = await newOrg();
    const { token } = await invoiceWithLink(o);
    const { path, webhookSecret } = await connect(o);
    const { checkout_url } = body(await anon("POST", `/public/invoices/${token}/pay`)).data;
    const sid = sessionOf(checkout_url);
    stripe.complete(sid, "paid");
    const post = (url: string, b: string, signature?: string) =>
      env.app.inject({
        method: "POST",
        url,
        headers: {
          "content-type": "application/json",
          ...(signature ? { "stripe-signature": signature } : {}),
        },
        payload: b,
      });
    const good = stripe.signedEvent("checkout.session.completed", sid);
    // Body changed after signing.
    const tampered = await post(
      path,
      good.body.replace('"livemode":false', '"livemode":false '),
      good.signature,
    );
    expect(tampered.statusCode).toBe(400);
    expect(body(tampered).error!.code).toBe("invalid_signature");
    expect((await post(path, good.body)).statusCode).toBe(400); // no header
    expect(
      (
        await post(
          path,
          good.body,
          stripe.signedEvent("checkout.session.completed", sid, { secret: "whsec_wrong" }).signature,
        )
      ).statusCode,
    ).toBe(400);
    const stale = stripe.signedEvent("checkout.session.completed", sid, {
      timestamp: Math.floor(env.clock.now().getTime() / 1000) - 301,
    });
    expect((await post(path, stale.body, stale.signature)).statusCode).toBe(400);
    expect(
      (await post("/api/v1/webhooks/stripe/" + "x".repeat(43), good.body, good.signature)).statusCode,
    ).toBe(404);
    expect((await post(path.replace("/stripe/", "/razorpay/"), good.body, good.signature)).statusCode).toBe(
      404,
    );
    const stored = await withTenant(
      env.db,
      o.orgId,
      async (tx) => (await tx.query("SELECT count(*)::int AS n FROM gateway_events")).rows[0].n,
    );
    expect(stored).toBe(0);
    // While a secret is being rolled Stripe sends two v1 signatures; either may match.
    const both = `${good.signature},v1=${"0".repeat(64)}`;
    expect((await post(path, good.body, both)).statusCode).toBe(200);
    expect(webhookSecret).toMatch(/^whsec_/);
  });

  it("ONL-SEC-002 tenant isolation: an event about another organization's checkout changes nothing, even when correctly signed", async () => {
    const a = await newOrg();
    const b = await newOrg();
    const ga = await connect(a, "acct_tenant_a");
    await connect(b, "acct_tenant_b");
    const inv = await invoiceWithLink(b);
    const { checkout_url } = body(await anon("POST", `/public/invoices/${inv.token}/pay`)).data;
    const sid = sessionOf(checkout_url);
    stripe.complete(sid, "paid");
    // Organization A's endpoint receives a valid A-signed event naming B's session.
    const forged = stripe.signedEvent("checkout.session.completed", sid, { secret: ga.webhookSecret });
    const res = await env.app.inject({
      method: "POST",
      url: ga.path,
      headers: { "content-type": "application/json", "stripe-signature": forged.signature },
      payload: forged.body,
    });
    expect(res.statusCode).toBe(200);
    const evA = await withTenant(
      env.db,
      a.orgId,
      async (tx) => (await tx.query("SELECT status, last_error FROM gateway_events")).rows,
    );
    expect(evA).toEqual([
      { status: "ignored", last_error: "No checkout of this organization matches the event" },
    ]);
    expect((await invoiceOf(b, inv.invoice.id)).status).toBe("issued");
    expect(body(await a.client.get("/online-payments")).data.data).toHaveLength(0);
    // B's own endpoint settles it.
    await stripe.sendEvent("checkout.session.completed", sid);
    expect((await invoiceOf(b, inv.invoice.id)).status).toBe("paid");
  });

  it("ONL-SEC-003 trusts the gateway's record over the event: a 'completed' event for an unpaid checkout records nothing", async () => {
    const o = await newOrg();
    const { invoice, token } = await invoiceWithLink(o);
    await connect(o);
    const { checkout_url } = body(await anon("POST", `/public/invoices/${token}/pay`)).data;
    // Signed and valid, but the checkout is still open at the gateway.
    expect(await stripe.sendEvent("checkout.session.completed", sessionOf(checkout_url))).toBe(200);
    expect((await invoiceOf(o, invoice.id)).status).toBe("issued");
    expect(body(await o.client.get(`/payments?company_id=${invoice.company_id}`)).data).toHaveLength(0);
  });
});

describe("reconciliation (ONL-REC)", () => {
  it("ONL-REC-001 a gateway amount that differs from the invoice balance is recorded as received and flagged for review", async () => {
    const o = await newOrg();
    const { invoice, token } = await invoiceWithLink(o);
    await connect(o);
    const { checkout_url } = body(await anon("POST", `/public/invoices/${token}/pay`)).data;
    const sid = sessionOf(checkout_url);
    // The gateway reports 10,000.00 collected instead of 11,800.00.
    stripe.complete(sid, "paid", { amountTotal: 1000000 });
    await stripe.sendEvent("checkout.session.completed", sid);
    expect(await invoiceOf(o, invoice.id)).toMatchObject({
      status: "partially_paid",
      amount_paid: "10000.00",
      balance_due: "1800.00",
    });
    const flagged = body(await o.client.get("/online-payments?needs_review=true")).data.data;
    expect(flagged).toHaveLength(1);
    expect(flagged[0]).toMatchObject({
      amount: "11800.00",
      amount_received: "10000.00",
      review_reason: "Received INR 10000.00, expected 11800.00",
    });
    const resolved = await o.client.post(`/online-payments/${flagged[0].id}/resolve-review`, {
      note: "Customer paid the rest by bank transfer",
    });
    expectStatus(resolved, 200);
    expect(body(await o.client.get("/online-payments?needs_review=true")).data.data).toHaveLength(0);
  });

  it("ONL-REC-002 an invoice settled another way: the open checkout is closed; money already paid becomes customer credit to refund", async () => {
    const o = await newOrg();
    const one = await invoiceWithLink(o);
    await connect(o);
    const c1 = body(await anon("POST", `/public/invoices/${one.token}/pay`)).data;
    // Staff record a bank transfer for the full amount before the customer pays online.
    expectStatus(
      await o.client.post("/payments", {
        company_id: one.invoice.company_id,
        amount: "11800.00",
        method: "bank_transfer",
        allocations: [{ invoice_id: one.invoice.id, amount: "11800.00" }],
      }),
      201,
    );
    env.clock.advance(15 * 60_000);
    const run = await (
      await import("../src/app.js")
    )
      .onlinePaymentsFor(
        (await import("../src/config/env.js")).loadConfig({
          NODE_ENV: "test",
          DATABASE_URL: "postgres://unused@localhost/x",
          SESSION_SECRET: "x".repeat(40),
          GATEWAY_SECRETS_KEY: KEY,
          STRIPE_API_BASE: stripe.url,
        }),
        env.db,
        env.clock,
      )
      .online.runPending();
    expect(run.checkouts).toBeGreaterThanOrEqual(1);
    expect(stripe.sessions.get(sessionOf(c1.checkout_url))!.status).toBe("expired");

    // Second invoice: the customer pays online while staff also recorded a transfer.
    const two = await invoiceWithLink(o);
    const c2 = body(await anon("POST", `/public/invoices/${two.token}/pay`)).data;
    expectStatus(
      await o.client.post("/payments", {
        company_id: two.invoice.company_id,
        amount: "11800.00",
        method: "bank_transfer",
        allocations: [{ invoice_id: two.invoice.id, amount: "11800.00" }],
      }),
      201,
    );
    stripe.complete(sessionOf(c2.checkout_url), "paid");
    await stripe.sendEvent("checkout.session.completed", sessionOf(c2.checkout_url));
    const online = body(await o.client.get(`/payments?company_id=${two.invoice.company_id}&method=online`))
      .data[0];
    expect(online).toMatchObject({ amount: "11800.00", amount_allocated: "0.00", unallocated: "11800.00" });
    const flagged = body(await o.client.get(`/online-payments?invoice_id=${two.invoice.id}`)).data.data[0];
    expect(flagged.needs_review).toBe(true);
    expect(flagged.review_reason).toContain(
      "already settled or voided; the money is kept as customer credit",
    );

    // Gateway refund of the duplicate, with an Idempotency-Key; a retry returns the same refund.
    const refund = (key: string, amount = "11800.00") =>
      env.app.inject({
        method: "POST",
        url: `/api/v1/payments/${online.id}/gateway-refund`,
        headers: {
          cookie: o.client.cookieHeader(),
          "x-csrf-token": o.client.cookieHeader().match(/veyra_csrf=([^;]+)/)![1]!,
          "idempotency-key": key,
        },
        payload: { amount, reason: "Paid twice" },
      });
    const r1 = await refund("refund-key-0001");
    expectStatus(r1, 200);
    expect(body(r1).data).toMatchObject({ status: "succeeded", replayed: false });
    expect(body(r1).data.provider_refund_id).toMatch(/^re_/);
    const r2 = await refund("refund-key-0001");
    // The stored response is returned as it was; no second gateway call, no second refund.
    expect(body(r2).data).toEqual(body(r1).data);
    expect(stripe.requests.filter((r) => r.path === "/v1/refunds")).toHaveLength(1);
    const after = body(await o.client.get(`/payments/${online.id}`)).data;
    expect(after).toMatchObject({ amount_refunded: "11800.00", unallocated: "0.00" });
    expect(after.refunds).toHaveLength(1);
    expect(after.refunds[0]).toMatchObject({ method: "online", reference: body(r1).data.provider_refund_id });
    // Nothing left to refund; manual payments cannot be refunded through the gateway.
    expectStatus(await refund("refund-key-0002", "1.00"), 422);
  });

  it("ONL-REC-003 a gateway outage while processing a webhook: the event is kept and retried by the job with backoff", async () => {
    const o = await newOrg();
    const { invoice, token } = await invoiceWithLink(o);
    await connect(o);
    const { checkout_url } = body(await anon("POST", `/public/invoices/${token}/pay`)).data;
    const sid = sessionOf(checkout_url);
    stripe.complete(sid, "paid");
    stripe.failNext(1); // the read-back fails
    expect(await stripe.sendEvent("checkout.session.completed", sid)).toBe(200); // acknowledged, kept
    const ev = await withTenant(
      env.db,
      o.orgId,
      async (tx) => (await tx.query("SELECT status, attempts, next_attempt_at FROM gateway_events")).rows[0],
    );
    expect(ev).toMatchObject({ status: "failed", attempts: 1 });
    expect(new Date(ev.next_attempt_at).getTime()).toBe(env.clock.now().getTime() + 60_000);
    expect((await invoiceOf(o, invoice.id)).status).toBe("issued");
    env.clock.advance(61_000);
    const { online } = (await import("../src/app.js")).onlinePaymentsFor(
      (await import("../src/config/env.js")).loadConfig({
        NODE_ENV: "test",
        DATABASE_URL: "postgres://unused@localhost/x",
        SESSION_SECRET: "x".repeat(40),
        GATEWAY_SECRETS_KEY: KEY,
        STRIPE_API_BASE: stripe.url,
      }),
      env.db,
      env.clock,
    );
    const r = await online.runPending();
    expect(r.events).toBeGreaterThanOrEqual(1);
    expect((await invoiceOf(o, invoice.id)).status).toBe("paid");
    env.clock.set(NOW);
  });

  it("ONL-REC-004 the database refuses to record the same gateway payment twice or reopen a settled attempt", async () => {
    const o = await newOrg();
    const { invoice, token } = await invoiceWithLink(o);
    await connect(o);
    const { attempt_id, checkout_url } = body(await anon("POST", `/public/invoices/${token}/pay`)).data;
    stripe.complete(sessionOf(checkout_url), "paid");
    await stripe.sendEvent("checkout.session.completed", sessionOf(checkout_url));
    await withTenant(env.db, o.orgId, async (tx) => {
      const p = (await tx.query("SELECT * FROM payments WHERE gateway_id IS NOT NULL")).rows[0];
      await tx.query("SAVEPOINT s");
      await expect(
        tx.query(
          `INSERT INTO payments (id, organization_id, number, company_id, payment_date, amount, currency, method, unallocated,
             gateway_id, provider_payment_id) VALUES (gen_random_uuid(), $1, 'X-1', $2, $3, 1, 'INR', 'online', 1, $4, $5)`,
          [o.orgId, invoice.company_id, p.payment_date, p.gateway_id, p.provider_payment_id],
        ),
      ).rejects.toThrow(/payments_provider_payment_uniq/);
      await tx.query("ROLLBACK TO SAVEPOINT s");
      await expect(
        tx.query("UPDATE online_payment_attempts SET status = 'open', payment_id = NULL WHERE id = $1", [
          attempt_id,
        ]),
      ).rejects.toThrow(/already succeeded/);
    });
  });
});

describe("adapter units (ONL-UNIT)", () => {
  it("ONL-UNIT-001 converts amounts to Stripe minor units by currency and refuses what Stripe cannot charge", async () => {
    const { toMinor, fromMinor } = await import("../src/modules/gateway/application/gateway-common.js");
    expect(toMinor("11800.00", "INR")).toBe("1180000");
    expect(toMinor("900", "JPY")).toBe("900");
    expect(toMinor("12.345", "KWD")).toBe("12345");
    expect(fromMinor("1180000", "INR")).toBe("11800.00");
    expect(fromMinor("900", "JPY")).toBe("900");
    expect(fromMinor("12340", "KWD")).toBe("12.340");
    const adapter = new StripeAdapter(stripe.url, 2000);
    await expect(
      adapter.createCheckout(
        { secretKey: "sk_test_abcdefghijklmnop" },
        {
          attemptId: "a",
          amountMinor: "12345",
          currency: "KWD",
          description: "x",
          invoiceNumber: "x",
          successUrl: "https://x.test",
          cancelUrl: "https://x.test",
          expiresAt: new Date(),
          metadata: {},
        },
      ),
    ).rejects.toMatchObject({ gatewayCode: "amount_precision" });
    expect(formEncode({ a: { b: [{ c: 1 }] }, d: "x y", e: null })).toEqual([
      "a%5Bb%5D%5B0%5D%5Bc%5D=1",
      "d=x%20y",
    ]);
    expect(adapter.isLive({ secretKey: "rk_live_abc" })).toBe(true);
    expect(adapter.isLive({ secretKey: "sk_test_abc" })).toBe(false);
    void DAY;
  });
});
