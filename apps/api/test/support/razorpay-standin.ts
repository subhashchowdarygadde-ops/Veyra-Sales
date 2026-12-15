import { createHmac, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

/**
 * A local stand-in for the parts of the Razorpay API that VEYRA Sales uses, for tests only:
 * Payment Links (create, fetch, list, cancel), payment refunds and signed webhook delivery (real
 * hex HMAC-SHA256 of the raw body in X-Razorpay-Signature, event id in X-Razorpay-Event-Id), plus
 * a hosted "payment page". It is not Razorpay: it stands in for the network service so that our
 * own code runs for real in CI. Live behaviour is verified separately with Razorpay test-mode keys
 * (docs/testing/TESTING.md).
 */
export interface StandInLink {
  id: string;
  short_url: string;
  status: "created" | "partially_paid" | "paid" | "expired" | "cancelled";
  amount: number;
  amount_paid: number;
  currency: string;
  reference_id: string | null;
  description: string;
  expire_by: number;
  callback_url: string | null;
  callback_method: string | null;
  notes: Record<string, string>;
  payments: { payment_id: string; amount: number; status: string }[] | null;
  upi_link: boolean;
  accept_partial: boolean;
  keyId: string;
}

interface StandInPayment {
  id: string;
  amount: number;
  amount_refunded: number;
  status: "captured" | "failed";
  keyId: string;
}

export interface RazorpayStandIn {
  url: string;
  links: Map<string, StandInLink>;
  requests: { method: string; path: string; body: string }[];
  /** Key id -> key secret pairs the stand-in accepts. */
  keys: Map<string, string>;
  registerWebhook(url: string, secret: string, keyId: string): void;
  /** The customer pays the link (captured). */
  pay(linkId: string, opts?: { amount?: number }): StandInLink;
  /** A failed attempt on the link: the link stays open. */
  fail(linkId: string): StandInLink;
  expire(linkId: string): StandInLink;
  signedEvent(
    type: string,
    linkId: string,
    opts?: { eventId?: string | null; secret?: string },
  ): {
    body: string;
    signature: string;
    eventId: string | null;
  };
  sendEvent(
    type: string,
    linkId: string,
    opts?: { eventId?: string | null; secret?: string },
  ): Promise<number>;
  failNext(n: number): void;
  close(): Promise<void>;
}

const rid = (prefix: string) => `${prefix}_${randomBytes(7).toString("hex")}`;

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => resolve(data));
  });
}

export async function startRazorpayStandIn(
  port = 0,
  now: () => Date = () => new Date(),
): Promise<RazorpayStandIn> {
  const links = new Map<string, StandInLink>();
  const payments = new Map<string, StandInPayment>();
  const receipts = new Map<string, unknown>();
  const requests: RazorpayStandIn["requests"] = [];
  const keys = new Map<string, string>();
  const hooks = new Map<string, { url: string; secret: string }>();
  let failures = 0;
  let base = "";

  const keyFor = (req: IncomingMessage): string | null => {
    const auth = req.headers.authorization ?? "";
    if (!auth.startsWith("Basic ")) return null;
    const [id, secret] = Buffer.from(auth.slice(6), "base64").toString().split(":");
    return id && keys.get(id) === secret ? id : null;
  };
  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const badRequest = (res: ServerResponse, description: string, code = "BAD_REQUEST_ERROR") =>
    json(res, 400, { error: { code, description, reason: "input_validation_failed" } });
  const publicLink = ({ keyId: _k, ...l }: StandInLink) => l;

  const signedEvent: RazorpayStandIn["signedEvent"] = (type, linkId, opts = {}) => {
    const l = links.get(linkId)!;
    const payment = l.payments?.at(-1);
    const event = {
      entity: "event",
      account_id: "acc_standin",
      event: type,
      contains: payment ? ["payment_link", "order", "payment"] : ["payment_link"],
      payload: {
        payment_link: { entity: publicLink(l) },
        ...(payment
          ? {
              payment: { entity: { id: payment.payment_id, amount: payment.amount, status: payment.status } },
            }
          : {}),
      },
      created_at: Math.floor(now().getTime() / 1000),
    };
    const body = JSON.stringify(event);
    const secret = opts.secret ?? hooks.get(l.keyId)?.secret ?? "";
    const signature = createHmac("sha256", secret).update(body).digest("hex");
    const eventId = opts.eventId === undefined ? rid("evt") : opts.eventId;
    return { body, signature, eventId };
  };

  const sendEvent: RazorpayStandIn["sendEvent"] = async (type, linkId, opts = {}) => {
    const l = links.get(linkId)!;
    const hook = hooks.get(l.keyId);
    if (!hook) throw new Error(`no webhook registered for ${l.keyId}`);
    const { body, signature, eventId } = signedEvent(type, linkId, opts);
    const res = await fetch(hook.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-razorpay-signature": signature,
        ...(eventId ? { "x-razorpay-event-id": eventId } : {}),
      },
      body,
    });
    return res.status;
  };

  const pay: RazorpayStandIn["pay"] = (linkId, opts = {}) => {
    const l = links.get(linkId)!;
    if (l.status !== "created") throw new Error(`link is ${l.status}`);
    const p: StandInPayment = {
      id: rid("pay"),
      amount: opts.amount ?? l.amount,
      amount_refunded: 0,
      status: "captured",
      keyId: l.keyId,
    };
    payments.set(p.id, p);
    l.payments = [...(l.payments ?? []), { payment_id: p.id, amount: p.amount, status: "captured" }];
    l.amount_paid += p.amount;
    l.status = "paid";
    return l;
  };

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const body = await readBody(req);
    requests.push({ method: req.method ?? "", path: url.pathname + url.search, body });

    // ---- hosted payment page
    const page = /^\/pl\/(plink_[a-f0-9]+)(\/(pay|cancel))?$/.exec(url.pathname);
    if (page) {
      const l = links.get(page[1]!);
      if (!l) return json(res, 404, { error: { description: "No such link" } });
      if (req.method === "GET") {
        res.writeHead(200, { "content-type": "text/html" });
        return res.end(`<!doctype html><title>Test payment link</title><main>
          <h1>Test payment link (stand-in, not Razorpay)</h1>
          <p data-testid="amount">${(l.amount / 100).toFixed(2)} ${l.currency}</p>
          <p data-testid="status">${l.status}</p>
          <form method="post" action="/pl/${l.id}/pay"><button>Pay with UPI</button></form></main>`);
      }
      pay(l.id);
      void sendEvent("payment_link.paid", l.id).catch(() => undefined);
      const back = new URL(l.callback_url ?? "/", base);
      back.searchParams.set("razorpay_payment_link_id", l.id);
      back.searchParams.set("razorpay_payment_link_status", "paid");
      res.writeHead(303, { location: back.toString() });
      return res.end();
    }
    if (url.pathname === "/_control/health") return json(res, 200, { ok: true });
    if (url.pathname === "/_control/webhooks" && req.method === "POST") {
      // Like creating API keys (keySecret) and adding a webhook (url + secret) in the dashboard.
      const b = JSON.parse(body) as { url?: string; secret?: string; keyId: string; keySecret?: string };
      if (b.url && b.secret) hooks.set(b.keyId, { url: b.url, secret: b.secret });
      if (b.keySecret) keys.set(b.keyId, b.keySecret);
      return json(res, 200, { ok: true });
    }

    // ---- API
    const keyId = keyFor(req);
    if (!keyId)
      return json(res, 401, { error: { code: "BAD_REQUEST_ERROR", description: "Authentication failed" } });
    if (failures > 0) {
      failures--;
      return json(res, 500, {
        error: { code: "SERVER_ERROR", description: "The server encountered an error" },
      });
    }

    if (url.pathname === "/v1/payment_links" && req.method === "GET")
      return json(res, 200, {
        payment_links: [...links.values()]
          .filter((l) => l.keyId === keyId)
          .slice(0, Number(url.searchParams.get("count") ?? 10))
          .map(publicLink),
      });
    if (url.pathname === "/v1/payment_links" && req.method === "POST") {
      const p = JSON.parse(body) as Partial<StandInLink> & { expire_by?: number };
      if (!Number.isInteger(p.amount) || (p.amount ?? 0) < 100)
        return badRequest(res, "The amount must be at least INR 1.00");
      if (!p.currency) return badRequest(res, "The currency field is required");
      if (p.reference_id && p.reference_id.length > 40)
        return badRequest(res, "reference_id may not be greater than 40 characters");
      if (
        p.reference_id &&
        [...links.values()].some((l) => l.keyId === keyId && l.reference_id === p.reference_id)
      )
        return badRequest(res, `Payment Link with reference ${p.reference_id} already exists`);
      const nowS = Math.floor(now().getTime() / 1000);
      if (p.expire_by !== undefined && p.expire_by < nowS + 15 * 60)
        return badRequest(res, "expire_by should be at least 15 minutes after current time");
      const id = `plink_${randomBytes(7).toString("hex")}`;
      const l: StandInLink = {
        id,
        short_url: `${base}/pl/${id}`,
        status: "created",
        amount: p.amount!,
        amount_paid: 0,
        currency: p.currency,
        reference_id: p.reference_id ?? null,
        description: p.description ?? "",
        expire_by: p.expire_by ?? nowS + 180 * 86400,
        callback_url: p.callback_url ?? null,
        callback_method: p.callback_method ?? null,
        notes: p.notes ?? {},
        payments: null,
        upi_link: p.upi_link ?? false,
        accept_partial: p.accept_partial ?? false,
        keyId,
      };
      links.set(id, l);
      return json(res, 200, publicLink(l));
    }
    const link = /^\/v1\/payment_links\/(plink_[a-f0-9]+)(\/cancel)?$/.exec(url.pathname);
    if (link) {
      const l = links.get(link[1]!);
      if (!l || l.keyId !== keyId) return badRequest(res, "The id provided does not exist");
      if (link[2]) {
        if (l.status !== "created")
          return badRequest(res, `Payment Link cannot be cancelled as it is ${l.status}`);
        l.status = "cancelled";
      }
      return json(res, 200, publicLink(l));
    }
    const refund = /^\/v1\/payments\/(pay_[a-f0-9]+)\/refund$/.exec(url.pathname);
    if (refund && req.method === "POST") {
      const pmt = payments.get(refund[1]!);
      if (!pmt || pmt.keyId !== keyId) return badRequest(res, "The id provided does not exist");
      const p = JSON.parse(body || "{}") as { amount?: number; receipt?: string };
      const rkey = `${keyId}:${p.receipt}`;
      if (p.receipt && receipts.has(rkey)) return json(res, 200, receipts.get(rkey));
      const amount = p.amount ?? pmt.amount - pmt.amount_refunded;
      if (amount > pmt.amount - pmt.amount_refunded)
        return badRequest(res, "The refund amount provided is greater than amount captured");
      pmt.amount_refunded += amount;
      const r = {
        id: rid("rfnd"),
        entity: "refund",
        amount,
        payment_id: pmt.id,
        receipt: p.receipt ?? null,
        status: "processed",
      };
      if (p.receipt) receipts.set(rkey, r);
      return json(res, 200, r);
    }
    return json(res, 404, {
      error: { code: "BAD_REQUEST_ERROR", description: "The requested URL was not found on the server." },
    });
  });

  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : port}`;
  return {
    url: base,
    links,
    requests,
    keys,
    registerWebhook: (url, secret, keyId) => void hooks.set(keyId, { url, secret }),
    pay,
    fail(linkId) {
      const l = links.get(linkId)!;
      const p: StandInPayment = {
        id: rid("pay"),
        amount: l.amount,
        amount_refunded: 0,
        status: "failed",
        keyId: l.keyId,
      };
      payments.set(p.id, p);
      l.payments = [...(l.payments ?? []), { payment_id: p.id, amount: p.amount, status: "failed" }];
      return l;
    },
    expire(linkId) {
      const l = links.get(linkId)!;
      l.status = "expired";
      return l;
    },
    signedEvent,
    sendEvent,
    failNext: (n) => void (failures = n),
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
