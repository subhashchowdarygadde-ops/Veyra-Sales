import { randomBytes } from "node:crypto";
import { gstinCheckCharacter } from "@veyra-sales/money";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withTenant } from "../src/shared/db.js";
import { addMember, Client, createTestEnv, ownerWithOrg, type TestEnv } from "./helpers.js";

/**
 * Customer portal (Phase 5d, spec Module M): access given by the seller, sign-in by one-time
 * emailed link, separate portal sessions, and what a signed-in customer can see and do. Runs
 * against a real PostgreSQL database on a test clock; links are read from the email queue the
 * way a customer would receive them.
 */
let env: TestEnv;
const WEB = "https://sales.example.test";
const NOW = new Date("2027-03-10T06:30:00Z"); // 10 Mar 2027, 12:00 in India
const MIN = 60_000;
const DAY = 86_400_000;

beforeAll(async () => {
  env = await createTestEnv("veyra_sales_portal_api", { WEB_PUBLIC_URL: WEB, SESSION_TTL_HOURS: "8760" });
});
afterAll(async () => {
  await env?.close();
});
beforeEach(() => env.clock.set(NOW));

type Body = { data: any; error?: { code: string; message: string } };
const body = (res: { json(): unknown }) => res.json() as Body;
function expectStatus(res: { statusCode: number; body: string }, status: number) {
  if (res.statusCode !== status) throw new Error(`expected ${status}, got ${res.statusCode}: ${res.body}`);
}
const gstin = (state: string, pan: string) => {
  const first14 = `${state}${pan}1Z`;
  return first14 + gstinCheckCharacter(first14);
};

let n = 0;
async function newOrg() {
  const o = await ownerWithOrg(env.app, `portal-org-${++n}`);
  expectStatus(
    await o.client.post("/tax-registrations", {
      tax_id: gstin("29", `AAACP${String(6000 + n)}F`),
      legal_name: `Portal Test ${n} Pvt Ltd`,
      address_line1: "1 MG Road",
      city: "Bengaluru",
      postal_code: "560001",
      is_default: true,
    }),
    201,
  );
  const cats = body(await o.client.get("/tax-categories")).data as { id: string; name: string }[];
  return { ...o, gst18: cats.find((c) => c.name === "GST 18%")!.id };
}
type Org = Awaited<ReturnType<typeof newOrg>>;

async function customer(o: Org, email: string | null = `asha.${++n}@customer.test`) {
  const name = `${["Hampi", "Badami", "Aihole", "Pattadakal", "Belur", "Halebidu"][++n % 6]} ${randomBytes(3).toString("hex")} Ltd`;
  const created = await o.client.post("/companies", { name, region_code: "29" });
  expectStatus(created, 201);
  const c = body(created).data;
  await o.client.post(`/companies/${c.id}/addresses`, {
    kind: "billing",
    line1: "4 Residency Road",
    city: "Bengaluru",
    region_code: "29",
    postal_code: "560025",
    country: "IN",
    is_default: true,
  });
  const ct = await o.client.post("/contacts", {
    first_name: "Asha",
    last_name: "Rao",
    ...(email ? { email } : {}),
    company_id: c.id,
  });
  expectStatus(ct, 201);
  return { id: c.id as string, name, contactId: body(ct).data.id as string, email };
}

async function invoice(o: Org, companyId: string, unitPrice: string, issue = true) {
  const res = await o.client.post("/invoices", {
    company_id: companyId,
    payment_terms_days: 15,
    items: [{ name: "Consulting", quantity: "1", unit_price: unitPrice, tax_category_id: o.gst18 }],
  });
  expectStatus(res, 201);
  let inv = body(res).data;
  if (issue) {
    const issued = await o.client.post(`/invoices/${inv.id}/issue`, {});
    expectStatus(issued, 200);
    inv = body(issued).data.invoice;
  }
  return inv;
}

/** The link in the latest portal email to `email`, as the customer would click it. */
async function linkFor(orgId: string, email: string) {
  const rows = await withTenant(
    env.db,
    orgId,
    async (tx) =>
      (
        await tx.query<{ body_text: string; subject: string }>(
          `SELECT body_text, subject FROM email_messages
          WHERE related_type = 'portal_access' AND $1 = ANY(to_addresses) ORDER BY created_at DESC, id DESC`,
          [email],
        )
      ).rows,
  );
  const m = rows[0]?.body_text.match(/\/portal\/s\/([\w-]+)/);
  return { token: m?.[1] ?? null, count: rows.length, subject: rows[0]?.subject };
}

/** Give access, follow the invitation link and return a signed-in portal client. */
async function portalFor(o: Org, c: { contactId: string; email: string | null }) {
  expectStatus(await o.client.post(`/contacts/${c.contactId}/portal-access`), 200);
  const { token } = await linkFor(o.orgId, c.email!);
  const p = new Client(env.app, "veyra_portal_csrf");
  expectStatus(await p.post("/portal/sign-in", { token }), 200);
  return p;
}

describe("portal access and sign-in (PRT-AUTH)", () => {
  it("PRT-001 the seller gives a contact access; the invitation is emailed; only permitted staff can do it", async () => {
    const o = await newOrg();
    const c = await customer(o);
    const res = await o.client.post(`/contacts/${c.contactId}/portal-access`);
    expectStatus(res, 200);
    expect(body(res).data).toMatchObject({ status: "active", contact_id: c.contactId, email: c.email });
    const mail = await linkFor(o.orgId, c.email!);
    expect(mail.token).toBeTruthy();
    expect(mail.subject).toMatch(/^Your customer portal at portal-org-\d+$/);
    const list = body(await o.client.get(`/companies/${c.id}/portal-access`)).data;
    expect(list).toHaveLength(1);
    // Inviting again resends; still one access.
    expectStatus(await o.client.post(`/contacts/${c.contactId}/portal-access`), 200);
    expect((await linkFor(o.orgId, c.email!)).count).toBe(2);
    expect(body(await o.client.get(`/companies/${c.id}/portal-access`)).data).toHaveLength(1);
    // A contact without an email cannot be invited.
    const noEmail = await customer(o, null);
    const refused = await o.client.post(`/contacts/${noEmail.contactId}/portal-access`);
    expectStatus(refused, 422);
    // A viewer cannot see receivables, so cannot give access.
    const viewer = await addMember(env.app, o, "viewer", "portal-viewer");
    expect((await viewer.client.post(`/contacts/${c.contactId}/portal-access`)).statusCode).toBe(403);
    // Another organization cannot see the contact at all.
    const other = await newOrg();
    expect((await other.client.post(`/contacts/${c.contactId}/portal-access`)).statusCode).toBe(404);
    // Audited.
    const audit = await withTenant(
      env.db,
      o.orgId,
      async (tx) =>
        (await tx.query("SELECT action FROM audit_logs WHERE entity_type = 'portal_access' ORDER BY id"))
          .rows,
    );
    expect(audit.map((a) => a.action)).toEqual(["portal.access_granted", "portal.invitation_resent"]);
  });

  it("PRT-002 a link signs in once; portal and staff sessions never stand in for each other", async () => {
    const o = await newOrg();
    const c = await customer(o);
    expectStatus(await o.client.post(`/contacts/${c.contactId}/portal-access`), 200);
    const { token } = await linkFor(o.orgId, c.email!);
    const p = new Client(env.app, "veyra_portal_csrf");
    const signedIn = await p.post("/portal/sign-in", { token });
    expectStatus(signedIn, 200);
    const portalCookie = signedIn.cookies.find((k) => k.name === "veyra_portal")!;
    expect(portalCookie).toMatchObject({ httpOnly: true, sameSite: "Lax", path: "/api/v1/portal" });
    const me = body(await p.get("/portal/me")).data;
    expect(me).toMatchObject({ first_name: "Asha", email: c.email, company_name: c.name });
    expect(me.organization).toMatch(/^portal-org-\d+$/);
    // Used once.
    const again = await new Client(env.app, "veyra_portal_csrf").post("/portal/sign-in", { token });
    expectStatus(again, 401);
    // The staff session does not open the portal, and the portal session does not open the staff API.
    expect((await o.client.get("/portal/me")).statusCode).toBe(401);
    expect((await p.get("/invoices")).statusCode).toBe(401);
    expect((await p.get(`/companies/${c.id}/portal-access`)).statusCode).toBe(401);
    // An invitation link expires after 7 days.
    expectStatus(await o.client.post(`/contacts/${c.contactId}/portal-access`), 200);
    const late = await linkFor(o.orgId, c.email!);
    env.clock.advance(7 * DAY + MIN);
    expectStatus(
      await new Client(env.app, "veyra_portal_csrf").post("/portal/sign-in", { token: late.token }),
      401,
    );
    // A made-up token is refused the same way.
    expectStatus(
      await new Client(env.app, "veyra_portal_csrf").post("/portal/sign-in", { token: "x".repeat(43) }),
      401,
    );
  });

  it("PRT-003 asking for a sign-in link answers the same for any address and is throttled", async () => {
    const o = await newOrg();
    const c = await customer(o);
    expectStatus(await o.client.post(`/contacts/${c.contactId}/portal-access`), 200);
    const anon = new Client(env.app, "veyra_portal_csrf");
    const unknown = await anon.post("/portal/sign-in/request", { email: "nobody@nowhere.test" });
    const known = await anon.post("/portal/sign-in/request", { email: c.email!.toUpperCase() });
    expect([unknown.statusCode, known.statusCode]).toEqual([202, 202]);
    expect(unknown.body.replace(/"request_id":"[^"]+"/, "")).toBe(
      known.body.replace(/"request_id":"[^"]+"/, ""),
    );
    const first = await linkFor(o.orgId, c.email!);
    expect(first.count).toBe(2); // invitation + sign-in link
    expect(first.subject).toMatch(/^Sign in to the /);
    for (let i = 0; i < 4; i++) await anon.post("/portal/sign-in/request", { email: c.email });
    expect((await linkFor(o.orgId, c.email!)).count).toBe(4); // 3 sign-in links in 15 minutes, then silence
    // A sign-in link lasts 15 minutes.
    env.clock.advance(16 * MIN);
    expectStatus(await anon.post("/portal/sign-in", { token: first.token }), 401);
    await anon.post("/portal/sign-in/request", { email: c.email });
    const fresh = await linkFor(o.orgId, c.email!);
    expectStatus(await anon.post("/portal/sign-in", { token: fresh.token }), 200);
  });

  it("PRT-004 sessions end on sign-out, after an hour idle, after 12 hours, and when access is revoked; CSRF is required", async () => {
    const o = await newOrg();
    const c = await customer(o);
    const p = await portalFor(o, c);
    expectStatus(await p.get("/portal/overview"), 200);
    // State-changing requests need the portal CSRF header.
    const noCsrf = new Client(env.app, "veyra_portal_csrf");
    await noCsrf.post("/portal/sign-in/request", { email: c.email });
    const s2 = await portalFor(o, c);
    s2.dropCsrf();
    expect((await s2.patch("/portal/me", { job_title: "Buyer" })).statusCode).toBe(403);

    // Idle: 59 minutes is fine, then 61 minutes without use ends it.
    env.clock.advance(59 * MIN);
    expectStatus(await p.get("/portal/me"), 200);
    env.clock.advance(61 * MIN);
    expectStatus(await p.get("/portal/me"), 401);

    // Absolute limit: used every 50 minutes, the session still ends at 12 hours.
    const q = await portalFor(o, c);
    for (let i = 0; i < 14; i++) {
      env.clock.advance(50 * MIN);
      const r = await q.get("/portal/me");
      expect(r.statusCode).toBe(i < 14 && (i + 1) * 50 < 12 * 60 ? 200 : 401);
    }

    // Sign-out.
    const s = await portalFor(o, c);
    expectStatus(await s.post("/portal/sign-out"), 200);
    expectStatus(await s.get("/portal/me"), 401);

    // Revoking access ends every session at once and stops new links.
    const a = await portalFor(o, c);
    const b = await portalFor(o, c);
    const access = body(await o.client.get(`/companies/${c.id}/portal-access`)).data[0];
    expectStatus(await o.client.post(`/portal-access/${access.id}/revoke`), 200);
    expect([(await a.get("/portal/me")).statusCode, (await b.get("/portal/me")).statusCode]).toEqual([
      401, 401,
    ]);
    const before = (await linkFor(o.orgId, c.email!)).count;
    await new Client(env.app).post("/portal/sign-in/request", { email: c.email });
    expect((await linkFor(o.orgId, c.email!)).count).toBe(before);
    expect((await o.client.post(`/portal-access/${access.id}/revoke`)).statusCode).toBe(409);
  });
});

describe("what the customer sees and does (PRT)", () => {
  it("PRT-005 invoices: only the customer's own issued invoices, with PDF, balances and overdue status", async () => {
    const o = await newOrg();
    const c = await customer(o);
    const other = await customer(o);
    const issued = await invoice(o, c.id, "10000"); // 11,800.00
    const draft = await invoice(o, c.id, "500", false);
    const theirs = await invoice(o, other.id, "700");
    const p = await portalFor(o, c);

    const list = body(await p.get("/portal/invoices")).data;
    expect(list.map((i: any) => i.number)).toEqual([issued.number]);
    expect(list[0]).toMatchObject({ grand_total: "11800.00", balance_due: "11800.00", status: "issued" });
    const view = body(await p.get(`/portal/invoices/${issued.id}`)).data;
    expect(view).toMatchObject({ number: issued.number, grand_total: "11800.00", balance_due: "11800.00" });
    expect(view.items[0]).not.toHaveProperty("product_id");
    const pdf = await p.get(`/portal/invoices/${issued.id}/pdf?download=1`);
    expectStatus(pdf, 200);
    expect(pdf.headers["content-type"]).toBe("application/pdf");
    expect(pdf.headers["content-disposition"]).toMatch(/^attachment/);
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
    // Drafts and other customers' invoices do not exist for this customer.
    for (const id of [draft.id, theirs.id]) {
      expect((await p.get(`/portal/invoices/${id}`)).statusCode).toBe(404);
      expect((await p.get(`/portal/invoices/${id}/pdf`)).statusCode).toBe(404);
    }
    // Overview, then 16 days later the invoice is overdue.
    expect(body(await p.get("/portal/overview")).data.balances).toEqual([
      { currency: "INR", outstanding: "11800.00", overdue: "0.00", open_invoices: 1, overdue_invoices: 0 },
    ]);
    env.clock.advance(16 * DAY);
    const p2 = await portalFor(o, c);
    expect(body(await p2.get("/portal/invoices?status=open")).data[0].status).toBe("overdue");
    expect(body(await p2.get("/portal/overview")).data.balances[0]).toMatchObject({
      overdue: "11800.00",
      overdue_invoices: 1,
    });
    expect(body(await p2.get("/portal/invoices?status=paid")).data).toEqual([]);

    // Another organization's customer with a session cannot read this organization's invoice.
    const o2 = await newOrg();
    const c2 = await customer(o2);
    const stranger = await portalFor(o2, c2);
    expect((await stranger.get(`/portal/invoices/${issued.id}`)).statusCode).toBe(404);
  });

  it("PRT-006 paying online starts from a customer link; nothing is recorded until the gateway confirms", async () => {
    const o = await newOrg();
    const c = await customer(o);
    const inv = await invoice(o, c.id, "2000"); // 2,360.00
    const p = await portalFor(o, c);
    const res = await p.post(`/portal/invoices/${inv.id}/pay`);
    expectStatus(res, 200);
    const { url, token } = body(res).data;
    expect(url).toBe(`${WEB}/i/${token}`);
    const publicView = await new Client(env.app).get(`/public/invoices/${token}`);
    expectStatus(publicView, 200);
    expect(body(publicView).data.balance_due).toBe("2360.00");
    // No payment exists just because the customer started to pay.
    expect(body(await p.get(`/portal/invoices/${inv.id}`)).data.amount_paid).toBe("0.00");
    expect(body(await p.get("/portal/payments")).data).toEqual([]);
    // Once paid in full there is nothing to pay.
    expectStatus(
      await o.client.post("/payments", {
        company_id: c.id,
        amount: "2360",
        method: "upi",
        reference: "UTR123456",
        allocations: [{ invoice_id: inv.id, amount: "2360" }],
      }),
      201,
    );
    expect((await p.post(`/portal/invoices/${inv.id}/pay`)).statusCode).toBe(409);
  });

  it("PRT-007 quotations: the customer accepts or rejects through the portal, recorded as theirs", async () => {
    const o = await newOrg();
    const c = await customer(o);
    const mk = async () => {
      const q = body(
        await o.client.post("/quotations", {
          company_id: c.id,
          items: [{ name: "Annual support", quantity: "1", unit_price: "50000", tax_category_id: o.gst18 }],
        }),
      ).data;
      return q;
    };
    const draft = await mk();
    const a = await mk();
    const b = await mk();
    for (const q of [a, b]) expectStatus(await o.client.post(`/quotations/${q.id}/send`, {}), 200);
    const p = await portalFor(o, c);
    const list = body(await p.get("/portal/quotations")).data;
    expect(list.map((q: any) => q.number).sort()).toEqual([a.number, b.number].sort());
    expect(list[0]).toMatchObject({ status: "sent", grand_total: "59000.00" });
    expect((await p.get(`/portal/quotations/${draft.id}`)).statusCode).toBe(404);
    expect(body(await p.get("/portal/overview")).data.quotations_awaiting_answer).toBe(2);
    const pdf = await p.get(`/portal/quotations/${a.id}/pdf`);
    expect(pdf.headers["content-type"]).toBe("application/pdf");

    const accepted = await p.post(`/portal/quotations/${a.id}/accept`, { note: "Please start in April" });
    expectStatus(accepted, 200);
    expect(body(accepted).data).toMatchObject({
      status: "accepted",
      decided_by_name: "Asha Rao",
      can_respond: false,
    });
    expect((await p.post(`/portal/quotations/${a.id}/accept`, {})).statusCode).toBe(409);
    expectStatus(await p.post(`/portal/quotations/${b.id}/reject`, {}), 422); // a reason is required
    const rejected = await p.post(`/portal/quotations/${b.id}/reject`, { reason: "Over budget" });
    expect(body(rejected).data).toMatchObject({ status: "rejected", rejection_reason: "Over budget" });
    // The seller sees who decided and how.
    const seen = body(await o.client.get(`/quotations/${a.id}`)).data;
    expect(seen).toMatchObject({
      status: "accepted",
      decision_channel: "portal",
      decided_by_name: "Asha Rao",
    });
    const audit = await withTenant(
      env.db,
      o.orgId,
      async (tx) =>
        (
          await tx.query(
            "SELECT action, actor_type FROM audit_logs WHERE entity_type = 'quotation' AND actor_type = 'portal_customer' ORDER BY id",
          )
        ).rows,
    );
    expect(audit).toEqual([
      { action: "quotation.accepted", actor_type: "portal_customer" },
      { action: "quotation.rejected", actor_type: "portal_customer" },
    ]);
  });

  it("PRT-008 payments with receipts, credit notes and the statement, all limited to this customer", async () => {
    const o = await newOrg();
    const c = await customer(o);
    const other = await customer(o);
    const inv = await invoice(o, c.id, "10000"); // 11,800.00
    const paid = body(
      await o.client.post("/payments", {
        company_id: c.id,
        amount: "5000",
        method: "bank_transfer",
        reference: "NEFT-778",
        allocations: [{ invoice_id: inv.id, amount: "5000" }],
      }),
    ).data;
    const otherInv = await invoice(o, other.id, "100");
    const otherPay = body(
      await o.client.post("/payments", {
        company_id: other.id,
        amount: "118",
        method: "cash",
        allocations: [{ invoice_id: otherInv.id, amount: "118" }],
      }),
    ).data;
    const lines = body(await o.client.get(`/invoices/${inv.id}/creditable`)).data;
    const cnDraft = body(
      await o.client.post(`/invoices/${inv.id}/credit-notes`, {
        reason: "discount",
        reason_note: "Agreed discount",
        lines: [{ invoice_item_id: lines[0].invoice_item_id, amount: "1000" }],
      }),
    ).data;
    expectStatus(await o.client.post(`/credit-notes/${cnDraft.id}/issue`, {}), 200);

    const p = await portalFor(o, c);
    const payments = body(await p.get("/portal/payments")).data;
    expect(payments).toHaveLength(1);
    expect(payments[0]).toMatchObject({
      number: paid.number,
      amount: "5000.00",
      reference: "NEFT-778",
      applied_to: [{ invoice_id: inv.id, invoice_number: inv.number, amount: "5000.00" }],
    });
    const receipt = await p.get(`/portal/payments/${paid.id}/receipt.pdf`);
    expectStatus(receipt, 200);
    expect(receipt.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
    expect((await p.get(`/portal/payments/${otherPay.id}/receipt.pdf`)).statusCode).toBe(404);
    // Staff can print the same receipt.
    expect((await o.client.get(`/payments/${paid.id}/receipt.pdf`)).headers["content-type"]).toBe(
      "application/pdf",
    );

    const cns = body(await p.get("/portal/credit-notes")).data;
    expect(cns).toHaveLength(1);
    expect(cns[0]).toMatchObject({ grand_total: "1180.00", invoice_number: inv.number });
    expect((await p.get(`/portal/credit-notes/${cns[0].id}/pdf`)).headers["content-type"]).toBe(
      "application/pdf",
    );

    // Statement: 11,800.00 invoiced - 5,000.00 paid - 1,180.00 credited = 5,620.00.
    const st = body(await p.get("/portal/statement?from=2027-03-01&to=2027-03-31")).data;
    expect(st).toMatchObject({
      currency: "INR",
      opening_balance: "0.00",
      total_debits: "11800.00",
      total_credits: "6180.00",
      closing_balance: "5620.00",
    });
    expect(st.customer.name).toBe(c.name);
    expect(st.entries.map((e: any) => e.type).sort()).toEqual(["credit_note", "invoice", "payment"]);
    const stPdf = await p.get("/portal/statement?from=2027-03-01&to=2027-03-31&format=pdf");
    expect(stPdf.headers["content-type"]).toBe("application/pdf");
  });

  it("PRT-009 the customer updates their own name, phone and job title only; changes are audited", async () => {
    const o = await newOrg();
    const c = await customer(o);
    const p = await portalFor(o, c);
    const res = await p.patch("/portal/me", { phone: "98450 12345", job_title: "Accounts head" });
    expectStatus(res, 200);
    expect(body(res).data).toMatchObject({
      phone: "+919845012345",
      job_title: "Accounts head",
      email: c.email,
    });
    expectStatus(await p.patch("/portal/me", { phone: "12" }), 422);
    expectStatus(await p.patch("/portal/me", { email: "new@customer.test" }), 422);
    expectStatus(await p.patch("/portal/me", { first_name: "" }), 422);
    const staffView = body(await o.client.get(`/contacts/${c.contactId}`)).data;
    expect(staffView).toMatchObject({ phone: "+919845012345", job_title: "Accounts head", email: c.email });
    const audit = await withTenant(
      env.db,
      o.orgId,
      async (tx) =>
        (
          await tx.query(
            "SELECT actor_type, changes FROM audit_logs WHERE action = 'contact.updated_by_customer'",
          )
        ).rows,
    );
    expect(audit).toEqual([
      {
        actor_type: "portal_customer",
        changes: {
          phone: { from: null, to: "+919845012345" },
          job_title: { from: null, to: "Accounts head" },
        },
      },
    ]);
  });
});
