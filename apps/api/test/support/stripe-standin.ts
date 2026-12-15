import { createHmac, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

/**
 * A local stand-in for the parts of the Stripe API that VEYRA Sales uses, for tests only:
 * Checkout Sessions (create, retrieve with expanded PaymentIntent, list, expire), refunds and the
 * account, plus a hosted "checkout page" and signed webhook delivery (real HMAC-SHA256, Stripe's
 * header format). It is not Stripe: it stands in for the network service so that our own code
 * (signature checks, reconciliation, ledger, database) runs for real in CI. Live behaviour is
 * verified separately with Stripe test-mode keys (docs/testing/TESTING.md).
 */
export interface StandInSession {
  id: string;
  object: "checkout.session";
  url: string;
  status: "open" | "complete" | "expired";
  payment_status: "paid" | "unpaid";
  amount_total: number;
  currency: string;
  client_reference_id: string | null;
  metadata: Record<string, string>;
  livemode: boolean;
  expires_at: number;
  success_url: string;
  cancel_url: string;
  customer_email: string | null;
  payment_intent: string | null;
  account: string;
}

interface StandInIntent {
  id: string;
  object: "payment_intent";
  status: string;
  amount: number;
  amount_refunded: number;
  last_payment_error: { code: string; decline_code?: string; message: string } | null;
}

export type Outcome = "paid" | "processing" | "async_failed" | "declined";

export interface StripeStandIn {
  url: string;
  sessions: Map<string, StandInSession>;
  requests: { method: string; path: string; idempotencyKey: string | null }[];
  /** Keys the stand-in accepts (secret key -> account id). sk_test_* keys are accepted by default. */
  keys: Map<string, string>;
  /** Where to deliver webhooks for an account, and the signing secret. */
  registerWebhook(url: string, secret: string, account?: string): void;
  /** Simulate the customer finishing the hosted page. Returns the session. */
  complete(sessionId: string, outcome: Outcome, opts?: { amountTotal?: number }): StandInSession;
  /** Settle a "processing" session later (bank debit clears or fails). */
  settleAsync(sessionId: string, succeeded: boolean): StandInSession;
  expire(sessionId: string): StandInSession;
  /** Build and send a signed event; returns the HTTP status of our API's answer. */
  sendEvent(
    type: string,
    sessionId: string,
    opts?: { eventId?: string; secret?: string; timestamp?: number },
  ): Promise<number>;
  signedEvent(
    type: string,
    sessionId: string,
    opts?: { eventId?: string; secret?: string; timestamp?: number },
  ): {
    body: string;
    signature: string;
  };
  /** Make the next N API calls fail with HTTP 500 (gateway outage). */
  failNext(n: number): void;
  close(): Promise<void>;
}

const rid = (prefix: string) => `${prefix}_${randomBytes(12).toString("hex")}`;

function parseForm(body: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const pair of body.split("&").filter(Boolean)) {
    const [rawK, rawV = ""] = pair.split("=");
    const key = decodeURIComponent(rawK!.replace(/\+/g, " "));
    const value = decodeURIComponent(rawV.replace(/\+/g, " "));
    const path = key.split(/\[|\]/).filter((p) => p !== "");
    let node: Record<string, unknown> = out;
    path.forEach((p, i) => {
      if (i === path.length - 1) node[p] = value;
      else node = (node[p] ??= {}) as Record<string, unknown>;
    });
  }
  return out;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => resolve(data));
  });
}

export async function startStripeStandIn(
  port = 0,
  now: () => Date = () => new Date(),
): Promise<StripeStandIn> {
  const sessions = new Map<string, StandInSession>();
  const intents = new Map<string, StandInIntent>();
  const idem = new Map<string, unknown>();
  const requests: StripeStandIn["requests"] = [];
  const keys = new Map<string, string>();
  const hooks = new Map<string, { url: string; secret: string }>();
  let failures = 0;
  let base = "";

  const accountFor = (req: IncomingMessage): string | null => {
    const auth = req.headers.authorization ?? "";
    const key = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    if (keys.has(key)) return keys.get(key)!;
    return /^(sk|rk)_test_[A-Za-z0-9]{10,}$/.test(key) ? "acct_standin" : null;
  };
  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const withIntent = (s: StandInSession) => ({
    ...s,
    payment_intent: s.payment_intent ? (intents.get(s.payment_intent) ?? s.payment_intent) : null,
  });

  const signedEvent: StripeStandIn["signedEvent"] = (type, sessionId, opts = {}) => {
    const s = sessions.get(sessionId)!;
    const event = {
      id: opts.eventId ?? rid("evt"),
      object: "event",
      api_version: "2026-11-18.endive",
      created: Math.floor(now().getTime() / 1000),
      livemode: s.livemode,
      type,
      data: { object: s },
    };
    const body = JSON.stringify(event);
    const secret = opts.secret ?? hooks.get(s.account)?.secret ?? "";
    const t = opts.timestamp ?? Math.floor(now().getTime() / 1000);
    const sig = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
    return { body, signature: `t=${t},v1=${sig}` };
  };

  const sendEvent: StripeStandIn["sendEvent"] = async (type, sessionId, opts = {}) => {
    const s = sessions.get(sessionId)!;
    const hook = hooks.get(s.account);
    if (!hook) throw new Error(`no webhook registered for ${s.account}`);
    const { body, signature } = signedEvent(type, sessionId, opts);
    const res = await fetch(hook.url, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": signature },
      body,
    });
    return res.status;
  };

  const complete: StripeStandIn["complete"] = (sessionId, outcome, opts = {}) => {
    const s = sessions.get(sessionId)!;
    if (s.status !== "open") throw new Error(`session is ${s.status}`);
    const pi: StandInIntent = {
      id: s.payment_intent ?? rid("pi"),
      object: "payment_intent",
      status: "requires_payment_method",
      amount: opts.amountTotal ?? s.amount_total,
      amount_refunded: 0,
      last_payment_error: null,
    };
    intents.set(pi.id, pi);
    s.payment_intent = pi.id;
    if (opts.amountTotal !== undefined) s.amount_total = opts.amountTotal;
    if (outcome === "declined") {
      // A declined card leaves the session open: the customer can try another card.
      pi.last_payment_error = {
        code: "card_declined",
        decline_code: "insufficient_funds",
        message: "Your card has insufficient funds.",
      };
      return s;
    }
    s.status = "complete";
    if (outcome === "paid") {
      s.payment_status = "paid";
      pi.status = "succeeded";
    } else if (outcome === "processing") {
      pi.status = "processing";
    } else {
      pi.status = "requires_payment_method";
      pi.last_payment_error = {
        code: "payment_method_provider_decline",
        message: "The bank declined the debit.",
      };
    }
    return s;
  };

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const body = await readBody(req);
    const idemKey =
      typeof req.headers["idempotency-key"] === "string" ? req.headers["idempotency-key"] : null;
    requests.push({ method: req.method ?? "", path: url.pathname, idempotencyKey: idemKey });

    // ---- hosted checkout page (what the customer's browser sees)
    const pay = /^\/pay\/(cs_[a-z_0-9]+)(\/(pay|decline|cancel))?$/.exec(url.pathname);
    if (pay) {
      const s = sessions.get(pay[1]!);
      if (!s) return json(res, 404, { error: { message: "No such session" } });
      if (req.method === "GET") {
        res.writeHead(200, { "content-type": "text/html" });
        return res.end(`<!doctype html><title>Test checkout</title><main>
          <h1>Test checkout (stand-in, not Stripe)</h1>
          <p data-testid="amount">${(s.amount_total / 100).toFixed(2)} ${s.currency.toUpperCase()}</p>
          <p data-testid="status">${s.status}</p>
          <form method="post" action="/pay/${s.id}/pay"><button>Pay</button></form>
          <form method="post" action="/pay/${s.id}/decline"><button>Use a card that is declined</button></form>
          <form method="post" action="/pay/${s.id}/cancel"><button>Back to the merchant</button></form></main>`);
      }
      if (pay[3] === "cancel") {
        res.writeHead(303, { location: s.cancel_url });
        return res.end();
      }
      if (pay[3] === "decline") {
        complete(s.id, "declined");
        res.writeHead(303, { location: `/pay/${s.id}` });
        return res.end();
      }
      complete(s.id, "paid");
      // Like Stripe: the webhook goes out, and the browser is redirected; neither waits for the other.
      void sendEvent("checkout.session.completed", s.id).catch(() => undefined);
      res.writeHead(303, { location: s.success_url });
      return res.end();
    }

    if (url.pathname === "/_control/health") return json(res, 200, { ok: true });
    // ---- test control: register where webhooks go
    if (url.pathname === "/_control/webhooks" && req.method === "POST") {
      const b = JSON.parse(body) as { url: string; secret: string; account?: string };
      hooks.set(b.account ?? "acct_standin", { url: b.url, secret: b.secret });
      return json(res, 200, { ok: true });
    }

    // ---- API
    const account = accountFor(req);
    if (!account)
      return json(res, 401, {
        error: { type: "invalid_request_error", message: "Invalid API Key provided" },
      });
    if (failures > 0) {
      failures--;
      return json(res, 500, {
        error: { type: "api_error", message: "Something went wrong on Stripe's end." },
      });
    }
    if (idemKey && idem.has(`${account}:${idemKey}`))
      return json(res, 200, idem.get(`${account}:${idemKey}`));
    const remember = (value: unknown) => {
      if (idemKey) idem.set(`${account}:${idemKey}`, value);
      return json(res, 200, value);
    };

    if (url.pathname === "/v1/account" && req.method === "GET")
      return json(res, 200, { id: account, object: "account" });
    if (url.pathname === "/v1/checkout/sessions" && req.method === "GET")
      return json(res, 200, { object: "list", data: [] });
    if (url.pathname === "/v1/checkout/sessions" && req.method === "POST") {
      const p = parseForm(body) as {
        mode?: string;
        success_url?: string;
        cancel_url?: string;
        client_reference_id?: string;
        customer_email?: string;
        expires_at?: string;
        metadata?: Record<string, string>;
        line_items?: Record<
          string,
          { quantity: string; price_data: { currency: string; unit_amount: string } }
        >;
      };
      const item = p.line_items?.["0"];
      if (p.mode !== "payment" || !item || !p.success_url)
        return json(res, 400, {
          error: { type: "invalid_request_error", message: "Missing required param" },
        });
      const id = rid("cs_test");
      const s: StandInSession = {
        id,
        object: "checkout.session",
        url: `${base}/pay/${id}`,
        status: "open",
        payment_status: "unpaid",
        amount_total: Number(item.price_data.unit_amount) * Number(item.quantity),
        currency: item.price_data.currency,
        client_reference_id: p.client_reference_id ?? null,
        metadata: p.metadata ?? {},
        livemode: false,
        expires_at: Number(p.expires_at ?? Math.floor(now().getTime() / 1000) + 86400),
        success_url: p.success_url,
        cancel_url: p.cancel_url ?? p.success_url,
        customer_email: p.customer_email ?? null,
        payment_intent: null,
        account,
      };
      sessions.set(id, s);
      return remember(s);
    }
    const sess = /^\/v1\/checkout\/sessions\/(cs_[a-z_0-9]+)(\/expire)?$/.exec(url.pathname);
    if (sess) {
      const s = sessions.get(sess[1]!);
      if (!s || s.account !== account)
        return json(res, 404, { error: { message: "No such checkout.session" } });
      if (sess[2]) {
        if (s.status !== "open") return json(res, 400, { error: { message: "Session is not open" } });
        s.status = "expired";
        return remember(s);
      }
      return json(res, 200, url.searchParams.get("expand[0]") === "payment_intent" ? withIntent(s) : s);
    }
    if (url.pathname === "/v1/refunds" && req.method === "POST") {
      const p = parseForm(body) as { payment_intent?: string; amount?: string };
      const pi = p.payment_intent ? intents.get(p.payment_intent) : undefined;
      if (!pi || pi.status !== "succeeded")
        return json(res, 400, { error: { message: "No such payment_intent" } });
      const amount = Number(p.amount ?? pi.amount - pi.amount_refunded);
      if (amount > pi.amount - pi.amount_refunded)
        return json(res, 400, {
          error: { code: "amount_too_large", message: "Refund amount is greater than unrefunded amount" },
        });
      pi.amount_refunded += amount;
      return remember({
        id: rid("re"),
        object: "refund",
        amount,
        status: "succeeded",
        payment_intent: pi.id,
      });
    }
    return json(res, 404, {
      error: { message: `Unrecognized request URL (${req.method}: ${url.pathname})` },
    });
  });

  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : port}`;
  return {
    url: base,
    sessions,
    requests,
    keys,
    registerWebhook: (url, secret, acct = "acct_standin") => void hooks.set(acct, { url, secret }),
    complete,
    settleAsync(sessionId, succeeded) {
      const s = sessions.get(sessionId)!;
      const pi = intents.get(s.payment_intent!)!;
      if (succeeded) {
        s.payment_status = "paid";
        pi.status = "succeeded";
      } else {
        pi.status = "requires_payment_method";
        pi.last_payment_error = {
          code: "payment_method_provider_decline",
          message: "The bank declined the debit.",
        };
      }
      return s;
    },
    expire(sessionId) {
      const s = sessions.get(sessionId)!;
      s.status = "expired";
      return s;
    },
    sendEvent,
    signedEvent,
    failNext: (n) => void (failures = n),
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
