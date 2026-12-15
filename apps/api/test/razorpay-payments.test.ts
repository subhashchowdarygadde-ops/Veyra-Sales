import { randomBytes } from "node:crypto";
import { gstinCheckCharacter } from "@veyra-sales/money";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RazorpayAdapter, razorpaySignature } from "../src/modules/gateway/index.js";
import { withTenant } from "../src/shared/db.js";
import { SecretBox } from "../src/shared/secrets.js";
import { createTestEnv, ownerWithOrg, type TestEnv } from "./helpers.js";
import { startRazorpayStandIn, type RazorpayStandIn } from "./support/razorpay-standin.js";
import { startStripeStandIn, type StripeStandIn } from "./support/stripe-standin.js";

/**
 * Online payments through Razorpay (Phase 5b): key id + secret connection, Payment Links, signed
 * webhooks (X-Razorpay-Signature over the raw body), duplicate events by X-Razorpay-Event-Id,
 * expiry and cancellation, refunds, and routing INR invoices to Razorpay when Stripe is also
 * connected. Razorpay is a local stand-in (test/support); our side runs for real.
 */
let env: TestEnv;
let rzp: RazorpayStandIn;
let stripe: StripeStandIn;
let apiUrl = "";
const KEY = randomBytes(32).toString("base64");
const NOW = new Date("2026-12-15T06:30:00Z");

beforeAll(async () => {
  rzp = await startRazorpayStandIn(0, () => env.clock.now());
  stripe = await startStripeStandIn(0, () => env.clock.now());
  env = await createTestEnv("veyra_sales_razorpay_api", {
    WEB_PUBLIC_URL: "https://sales.example.test",
    GATEWAY_SECRETS_KEY: KEY,
    RAZORPAY_API_BASE: rzp.url,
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
  await rzp?.close();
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
const alnum = (n: number) =>
  randomBytes(n)
    .toString("base64")
    .replace(/[^A-Za-z0-9]/g, "")
    .padEnd(n, "x")
    .slice(0, n);

let n = 0;
async function newOrg(): Promise<Owner> {
  const o = await ownerWithOrg(env.app, `rzp-org-${++n}`);
  expectStatus(
    await o.client.post("/tax-registrations", {
      tax_id: gstin("29", `AAACR${String(4000 + n)}F`),
      legal_name: `Razorpay Test ${n} Pvt Ltd`,
      address_line1: "12 MG Road",
      city: "Bengaluru",
      postal_code: "560001",
      is_default: true,
    }),
    201,
  );
  return o;
}

async function connect(o: Owner) {
  const keyId = `rzp_test_${alnum(14)}`;
  const keySecret = alnum(24);
  const webhookSecret = alnum(20);
  rzp.keys.set(keyId, keySecret);
  const res = await o.client.post("/payment-gateways", {
    provider: "razorpay",
    public_key: keyId,
    secret_key: keySecret,
    webhook_secret: webhookSecret,
  });
  expectStatus(res, 201);
  const g = body(res).data;
  const path = new URL(g.webhook_url).pathname;
  rzp.registerWebhook(`${apiUrl}${path}`, webhookSecret, keyId);
  return { gateway: g, keyId, keySecret, webhookSecret, path };
}

async function invoiceWithLink(o: Owner) {
  const c = body(
    await o.client.post("/companies", {
      name: `${["Sharavati", "Tungabhadra", "Kumaradhara", "Arkavathi"][++n % 4]} ${randomBytes(3).toString("hex")} Stores`,
      region_code: "29",
    }),
  ).data;
  await o.client.post(`/companies/${c.id}/addresses`, {
    kind: "billing",
    line1: "8 Brigade Road",
    city: "Bengaluru",
    region_code: "29",
    postal_code: "560025",
    country: "IN",
    is_default: true,
  });
  await o.client.post("/contacts", {
    first_name: "Ravi",
    last_name: "Kumar",
    email: `ravi.${n}@customer.test`,
    company_id: c.id,
  });
  const cats = body(await o.client.get("/tax-categories")).data as { id: string; name: string }[];
  const draft = body(
    await o.client.post("/invoices", {
      company_id: c.id,
      payment_terms_days: 15,
      items: [
        {
          name: "Annual support",
          quantity: "1",
          unit_price: "10000",
          tax_category_id: cats.find((x) => x.name === "GST 18%")!.id,
        },
      ],
    }),
  ).data;
  const issued = await o.client.post(`/invoices/${draft.id}/issue`, {});
  expectStatus(issued, 200);
  const link = body(await o.client.post(`/invoices/${draft.id}/share-link`, {})).data;
  return { invoice: body(issued).data.invoice, token: link.share_url.split("/i/")[1] as string };
}

const linkOf = (checkoutUrl: string) => checkoutUrl.split("/pl/")[1]!;
const invoiceOf = async (o: Owner, id: string) => body(await o.client.get(`/invoices/${id}`)).data;

describe("Razorpay connection (RZP-GW)", () => {
  it("RZP-GW-001 needs the key id and secret, verifies them, stores the secret encrypted, and refuses a key id change without reconnecting", async () => {
    const o = await newOrg();
    const missing = await o.client.post("/payment-gateways", { provider: "razorpay", secret_key: alnum(24) });
    expectStatus(missing, 422);
    expect(body(missing).error!.details[0]).toMatchObject({ field: "public_key", code: "invalid_key_id" });
    const badSecret = await o.client.post("/payment-gateways", {
      provider: "razorpay",
      public_key: `rzp_test_${alnum(14)}`,
      secret_key: "not-a-razorpay-secret!",
    });
    expect(body(badSecret).error!.details[0]).toMatchObject({ field: "secret_key", code: "invalid_api_key" });
    // Well-formed but unknown to Razorpay: Razorpay answers 401.
    const rejected = await o.client.post("/payment-gateways", {
      provider: "razorpay",
      public_key: `rzp_test_${alnum(14)}`,
      secret_key: alnum(24),
    });
    expectStatus(rejected, 422);
    expect(body(rejected).error!.message).toBe("Razorpay rejected the key id or key secret");

    const { gateway, keyId, keySecret, webhookSecret } = await connect(o);
    expect(gateway).toMatchObject({
      provider: "razorpay",
      provider_label: "Razorpay",
      mode: "test",
      public_key: keyId,
      account_id: keyId,
      ready: true,
    });
    expect(gateway.webhook_url).toMatch(/\/api\/v1\/webhooks\/razorpay\/[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(body(await o.client.get("/payment-gateways")).data)).not.toContain(keySecret);
    const row = await withTenant(
      env.db,
      o.orgId,
      async (tx) => (await tx.query("SELECT * FROM payment_gateways")).rows[0],
    );
    const box = new SecretBox(KEY);
    expect(box.open(row.secret_key_enc, o.orgId)).toBe(keySecret);
    expect(box.open(row.webhook_secret_enc, o.orgId)).toBe(webhookSecret);

    const change = await o.client.patch(`/payment-gateways/${gateway.id}`, {
      public_key: `rzp_test_${alnum(14)}`,
    });
    expectStatus(change, 422);
    expect(body(change).error!.details[0]).toMatchObject({ field: "public_key", code: "reconnect_required" });
    expectStatus(await o.client.post(`/payment-gateways/${gateway.id}/test`, {}), 200);
  });

  it("RZP-GW-002 live mode is read from the key id", () => {
    const a = new RazorpayAdapter("http://unused", 1000);
    expect(a.isLive({ secretKey: "x", publicKey: "rzp_live_ABCDEFGH12345" })).toBe(true);
    expect(a.isLive({ secretKey: "x", publicKey: "rzp_test_ABCDEFGH12345" })).toBe(false);
  });
});

describe("Razorpay payments (RZP-PAY)", () => {
  it("RZP-PAY-001 a paid Payment Link settles the invoice only after the signed webhook and the read-back", async () => {
    const o = await newOrg();
    const { invoice, token } = await invoiceWithLink(o);
    await connect(o);
    expect(body(await anon("GET", `/public/invoices/${token}/pay`)).data).toMatchObject({
      available: true,
      provider: "razorpay",
      test_mode: true,
      amount: "11800.00",
    });
    const start = await anon("POST", `/public/invoices/${token}/pay`);
    expectStatus(start, 201);
    const { attempt_id, checkout_url } = body(start).data;
    const link = rzp.links.get(linkOf(checkout_url))!;
    expect(link).toMatchObject({
      amount: 1180000,
      currency: "INR",
      reference_id: attempt_id,
      accept_partial: false,
      upi_link: false,
      callback_method: "get",
      callback_url: `https://sales.example.test/i/${token}?payment=${attempt_id}`,
      expire_by: Math.floor(NOW.getTime() / 1000) + 3600,
    });
    expect(link.notes).toMatchObject({ attempt_id, invoice_id: invoice.id });
    // Pay again: the same open link.
    expect(body(await anon("POST", `/public/invoices/${token}/pay`)).data.attempt_id).toBe(attempt_id);

    // The browser returns with "paid" query parameters before paying: they change nothing.
    expect(body(await anon("GET", `/public/invoices/${token}/pay/${attempt_id}`)).data.status).toBe("open");
    expect((await invoiceOf(o, invoice.id)).status).toBe("issued");

    rzp.pay(link.id);
    expect(await rzp.sendEvent("payment_link.paid", link.id)).toBe(200);
    expect(await invoiceOf(o, invoice.id)).toMatchObject({ status: "paid", balance_due: "0.00" });
    const payments = body(await o.client.get(`/payments?company_id=${invoice.company_id}`)).data;
    expect(payments).toHaveLength(1);
    expect(payments[0]).toMatchObject({
      method: "online",
      amount: "11800.00",
      reference: link.payments![0]!.payment_id,
      gateway_provider: "razorpay",
    });
  });

  it("RZP-PAY-002 duplicate webhooks, with and without an event id, record the payment once", async () => {
    const o = await newOrg();
    const { invoice, token } = await invoiceWithLink(o);
    await connect(o);
    const { checkout_url } = body(await anon("POST", `/public/invoices/${token}/pay`)).data;
    const id = linkOf(checkout_url);
    rzp.pay(id);
    const statuses = [
      await rzp.sendEvent("payment_link.paid", id, { eventId: "evt_rzp_dup" }),
      await rzp.sendEvent("payment_link.paid", id, { eventId: "evt_rzp_dup" }),
      await rzp.sendEvent("payment_link.paid", id, { eventId: null }),
      await rzp.sendEvent("payment_link.paid", id, { eventId: null }),
      ...(await Promise.all(
        [1, 2, 3].map((i) => rzp.sendEvent("payment.captured", id, { eventId: `evt_c_${i}` })),
      )),
    ];
    expect(statuses.every((s) => s === 200)).toBe(true);
    expect(body(await o.client.get(`/payments?company_id=${invoice.company_id}`)).data).toHaveLength(1);
    const events = await withTenant(
      env.db,
      o.orgId,
      async (tx) => (await tx.query("SELECT provider_event_id FROM gateway_events")).rows,
    );
    // evt_rzp_dup once, the two header-less deliveries once (same body hash), three captured events.
    expect(events).toHaveLength(5);
    expect(events.filter((e) => e.provider_event_id.startsWith("body_"))).toHaveLength(1);
  });

  it("RZP-PAY-003 a failed attempt keeps the link open; an expired or cancelled link closes the attempt with nothing recorded", async () => {
    const o = await newOrg();
    const { invoice, token } = await invoiceWithLink(o);
    await connect(o);
    const first = body(await anon("POST", `/public/invoices/${token}/pay`)).data;
    rzp.fail(linkOf(first.checkout_url));
    await rzp.sendEvent("payment.failed", linkOf(first.checkout_url));
    expect(body(await anon("GET", `/public/invoices/${token}/pay/${first.attempt_id}`)).data.status).toBe(
      "open",
    );
    rzp.expire(linkOf(first.checkout_url));
    await rzp.sendEvent("payment_link.expired", linkOf(first.checkout_url));
    const attempt = body(await o.client.get(`/online-payments?invoice_id=${invoice.id}`)).data.data[0];
    expect(attempt.status).toBe("expired");
    expect(await invoiceOf(o, invoice.id)).toMatchObject({ status: "issued", balance_due: "11800.00" });
    // A new link is created for the next try.
    const second = body(await anon("POST", `/public/invoices/${token}/pay`)).data;
    expect(second.attempt_id).not.toBe(first.attempt_id);
    expect(linkOf(second.checkout_url)).not.toBe(linkOf(first.checkout_url));
  });
});

describe("Razorpay webhook security (RZP-SEC)", () => {
  it("RZP-SEC-001 rejects missing, tampered and wrong-secret signatures, storing nothing", async () => {
    const o = await newOrg();
    const { token } = await invoiceWithLink(o);
    const { path, webhookSecret } = await connect(o);
    const { checkout_url } = body(await anon("POST", `/public/invoices/${token}/pay`)).data;
    const id = linkOf(checkout_url);
    rzp.pay(id);
    const post = (b: string, signature?: string) =>
      env.app.inject({
        method: "POST",
        url: path,
        headers: {
          "content-type": "application/json",
          "x-razorpay-event-id": "evt_sec",
          ...(signature ? { "x-razorpay-signature": signature } : {}),
        },
        payload: b,
      });
    const good = rzp.signedEvent("payment_link.paid", id);
    expect((await post(good.body)).statusCode).toBe(400);
    expect((await post(good.body.replace('"paid"', '"paid" '), good.signature)).statusCode).toBe(400);
    expect((await post(good.body, razorpaySignature(good.body, "not-the-secret"))).statusCode).toBe(400);
    const wrongEndpoint = await env.app.inject({
      method: "POST",
      url: path.replace(/[^/]+$/, "x".repeat(43)),
      headers: { "content-type": "application/json", "x-razorpay-signature": good.signature },
      payload: good.body,
    });
    expect(wrongEndpoint.statusCode).toBe(404);
    const count = async () =>
      withTenant(env.db, o.orgId, async (tx) => (await tx.query("SELECT 1 FROM gateway_events")).rowCount);
    expect(await count()).toBe(0);
    expect((await post(good.body, razorpaySignature(good.body, webhookSecret))).statusCode).toBe(200);
    expect(await count()).toBe(1);
  });
});

describe("Razorpay refunds and routing (RZP-REF, RZP-ROUTE)", () => {
  it("RZP-REF-001 refunds a duplicate online payment through Razorpay, once per Idempotency-Key", async () => {
    const o = await newOrg();
    const { invoice, token } = await invoiceWithLink(o);
    await connect(o);
    const { checkout_url } = body(await anon("POST", `/public/invoices/${token}/pay`)).data;
    expectStatus(
      await o.client.post("/payments", {
        company_id: invoice.company_id,
        amount: "11800.00",
        method: "bank_transfer",
        allocations: [{ invoice_id: invoice.id, amount: "11800.00" }],
      }),
      201,
    );
    rzp.pay(linkOf(checkout_url));
    await rzp.sendEvent("payment_link.paid", linkOf(checkout_url));
    const online = body(await o.client.get(`/payments?company_id=${invoice.company_id}&method=online`))
      .data[0];
    expect(online).toMatchObject({ unallocated: "11800.00" });
    const refund = (key: string) =>
      env.app.inject({
        method: "POST",
        url: `/api/v1/payments/${online.id}/gateway-refund`,
        headers: {
          cookie: o.client.cookieHeader(),
          "x-csrf-token": o.client.cookieHeader().match(/veyra_csrf=([^;]+)/)![1]!,
          "idempotency-key": key,
        },
        payload: { amount: "5000.00", reason: "Paid twice" },
      });
    const r1 = await refund("rzp-refund-0001");
    expectStatus(r1, 200);
    expect(body(r1).data).toMatchObject({ status: "succeeded" });
    expect(body(r1).data.provider_refund_id).toMatch(/^rfnd_/);
    expectStatus(await refund("rzp-refund-0001"), 200);
    const calls = rzp.requests.filter((r) => r.path.endsWith("/refund"));
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]!.body)).toMatchObject({ amount: 500000 });
    const after = body(await o.client.get(`/payments/${online.id}`)).data;
    expect(after).toMatchObject({ amount_refunded: "5000.00", unallocated: "6800.00" });
  });

  it("RZP-ROUTE-001 with Stripe and Razorpay both connected, INR invoices go to Razorpay", async () => {
    const o = await newOrg();
    const { token } = await invoiceWithLink(o);
    const sk = `sk_test_${randomBytes(12).toString("hex")}`;
    stripe.keys.set(sk, `acct_route_${n}`);
    expectStatus(
      await o.client.post("/payment-gateways", {
        provider: "stripe",
        secret_key: sk,
        webhook_secret: `whsec_${randomBytes(16).toString("hex")}`,
      }),
      201,
    );
    expect(body(await anon("GET", `/public/invoices/${token}/pay`)).data.provider).toBe("stripe");
    const { gateway } = await connect(o);
    expect(body(await anon("GET", `/public/invoices/${token}/pay`)).data.provider).toBe("razorpay");
    // With Razorpay disabled, Stripe takes the invoice again.
    await o.client.patch(`/payment-gateways/${gateway.id}`, { status: "disabled" });
    expect(body(await anon("GET", `/public/invoices/${token}/pay`)).data.provider).toBe("stripe");
  });
});
