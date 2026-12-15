import { createServer } from "node:net";
import { gstinCheckCharacter } from "@veyra-sales/money";
import { SMTPServer } from "smtp-server";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { DAY } from "../src/shared/clock.js";
import { withTenant } from "../src/shared/db.js";
import { EmailDeliveryWorker, SmtpTransport, type EmailTransport } from "../src/shared/email.js";
import { addMember, createTestEnv, ownerWithOrg, type TestEnv } from "./helpers.js";

/**
 * Billing: invoices, payments, credit notes, receivables, reminders and email delivery.
 * Critical scenarios 3–6, 8 (billing records), 9 (invoice link) and 10 (concurrency) of the brief.
 * Every expected amount below is worked out by hand in the comments.
 */
let env: TestEnv;
const START = new Date("2026-12-14T09:00:00Z"); // 14:30 IST, Monday 14 Dec 2026
beforeAll(async () => {
  env = await createTestEnv("veyra_sales_billingtest_api", {
    WEB_PUBLIC_URL: "https://sales.example.test",
    SESSION_TTL_HOURS: "4320",
  });
});
afterAll(async () => env?.close());
afterEach(() => env.clock.set(START));

type Body = {
  data: any;
  meta: any;
  error?: { code: string; message: string; details: { field?: string; code: string; message: string }[] };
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

let n = 0;
async function newOrg(): Promise<Owner> {
  const o = await ownerWithOrg(env.app, `billing-org-${++n}`);
  expectStatus(
    await o.client.post("/tax-registrations", {
      tax_id: gstin("29", `AAACB${String(2000 + n)}F`),
      legal_name: `Billing Test ${n} Pvt Ltd`,
      address_line1: "5 Residency Road",
      city: "Bengaluru",
      postal_code: "560025",
      is_default: true,
    }),
    201,
  );
  return o;
}

async function gst18(o: Owner): Promise<string> {
  const cats = body(await o.client.get("/tax-categories")).data as { id: string; name: string }[];
  return cats.find((c) => c.name === "GST 18%")!.id;
}

/** A Karnataka customer with a billing address and a primary contact who has an email. */
const NAMES = [
  "Kaveri",
  "Tunga",
  "Sharavathi",
  "Netravati",
  "Hemavati",
  "Kabini",
  "Bhadra",
  "Malaprabha",
  "Ghataprabha",
  "Arkavathi",
];
async function customer(
  o: Owner,
  name = `${NAMES[++n % NAMES.length]} ${Math.random().toString(36).slice(2, 7)} Traders`,
) {
  const res = await o.client.post("/companies", { name, region_code: "29" });
  expectStatus(res, 201);
  const c = body(res).data;
  expectStatus(
    await o.client.post(`/companies/${c.id}/addresses`, {
      kind: "billing",
      line1: "44 Church Street",
      city: "Bengaluru",
      region_code: "29",
      postal_code: "560001",
      country: "IN",
      is_default: true,
    }),
    201,
  );
  const ct = await o.client.post("/contacts", {
    first_name: "Asha",
    last_name: "Rao",
    email: `asha.${n}@customer.test`,
    company_id: c.id,
  });
  expectStatus(ct, 201);
  return { ...c, contact_id: body(ct).data.id, email: body(ct).data.email };
}

/** Draft invoice with one 18% line; issue it when asked. Total = qty × price × 1.18. */
async function invoice(
  o: Owner,
  companyId: string,
  unitPrice: string,
  opts: { issue?: boolean; qty?: string; terms?: number } = {},
) {
  const res = await o.client.post("/invoices", {
    company_id: companyId,
    payment_terms_days: opts.terms ?? 30,
    items: [
      {
        name: "Consulting",
        quantity: opts.qty ?? "1",
        unit_price: unitPrice,
        tax_category_id: await gst18(o),
      },
    ],
  });
  expectStatus(res, 201);
  let inv = body(res).data;
  if (opts.issue !== false) {
    const issued = await o.client.post(`/invoices/${inv.id}/issue`, {});
    expectStatus(issued, 200);
    inv = body(issued).data.invoice;
  }
  return inv;
}

async function pay(
  o: Owner,
  companyId: string,
  amount: string,
  allocations: { invoice_id: string; amount: string }[] = [],
  extra: Record<string, unknown> = {},
) {
  const res = await o.client.post("/payments", {
    company_id: companyId,
    amount,
    method: "bank_transfer",
    allocations,
    ...extra,
  });
  return res;
}

const get = async (o: Owner, url: string) => {
  const res = await o.client.get(url);
  expectStatus(res, 200);
  return body(res).data;
};

describe("invoices (BIL-INV)", () => {
  it("BIL-INV-001 scenario 3: accepted quotation -> sales order -> invoice with the same values, customer details, taxes and references", async () => {
    const o = await newOrg();
    const c = await customer(o, "Kaveri Retail");
    const tax = await gst18(o);
    // 3 × 12,500.00 = 37,500.00, 10% off = 3,750.00 -> taxable 33,750.00; CGST 9% = 3,037.50, SGST 3,037.50;
    // total 39,825.00 (no round-off needed).
    const q = body(
      await o.client.post("/quotations", {
        company_id: c.id,
        contact_id: c.contact_id,
        items: [
          {
            name: "Implementation",
            quantity: "3",
            unit_price: "12500",
            discount: { type: "percent", value: "10" },
            tax_category_id: tax,
          },
        ],
      }),
    ).data;
    expectStatus(await o.client.post(`/quotations/${q.id}/send`, {}), 200);
    expectStatus(await o.client.post(`/quotations/${q.id}/accept`, { accepted_by_name: "Asha Rao" }), 200);
    // An order exists, so the quotation itself cannot also be invoiced directly.
    const so = body(
      await o.client.post(`/quotations/${q.id}/sales-order`, { customer_po_number: "PO-55" }),
    ).data;
    expect((await o.client.post(`/quotations/${q.id}/invoice`, {})).statusCode).toBe(409);

    const draftRes = await o.client.post(`/sales-orders/${so.id}/invoice`, {});
    expectStatus(draftRes, 201);
    const draft = body(draftRes).data;
    expect(draft).toMatchObject({
      status: "draft",
      number: null,
      company_id: c.id,
      contact_id: c.contact_id,
      sales_order_id: so.id,
      sales_order_number: so.number,
      quotation_id: q.id,
      quotation_number: q.number,
      customer_po_number: "PO-55",
      issue_date: "2026-12-14",
      due_date: "2027-01-13",
      payment_terms_days: 30,
      currency: "INR",
      tax_regime: "in_gst",
      tax_treatment: "regular",
      place_of_supply_region: "29",
      place_of_supply_country: "IN",
      subtotal: "37500.00",
      discount_total: "3750.00",
      taxable_total: "33750.00",
      tax_total: "6075.00",
      grand_total: "39825.00",
      balance_due: "39825.00",
    });
    expect(draft.tax_totals).toEqual([
      { type: "CGST", rate: "9", amount: "3037.50" },
      { type: "SGST", rate: "9", amount: "3037.50" },
    ]);
    expect(draft.grand_total).toBe(so.grand_total);
    expect(draft.customer).toMatchObject({
      name: "Kaveri Retail",
      address: { line1: "44 Church Street", region_code: "29", country: "IN" },
    });
    expect(draft.supplier).toMatchObject({
      tax_id: expect.stringMatching(/^29/),
      tax_id_type: "IN_GSTIN",
      registered: true,
    });
    // A second invoice for the same order is refused.
    expect((await o.client.post(`/sales-orders/${so.id}/invoice`, {})).statusCode).toBe(409);
    // The order and quotation screens find their invoice through these filters.
    expect(body(await o.client.get(`/invoices?sales_order_id=${so.id}`)).data.map((i: any) => i.id)).toEqual([
      draft.id,
    ]);
    expect(body(await o.client.get(`/invoices?quotation_id=${q.id}`)).data.map((i: any) => i.id)).toEqual([
      draft.id,
    ]);

    const issued = body(await o.client.post(`/invoices/${draft.id}/issue`, {})).data.invoice;
    expect(issued).toMatchObject({
      status: "issued",
      effective_status: "issued",
      number: "INV/26-27/00001",
      financial_year: "2026-27",
    });
    expect(
      issued.items.map((i: any) => [i.name, i.quantity, i.unit_price, i.line_discount, i.taxable, i.total]),
    ).toEqual([["Implementation", "3.0000", "12500.0000", "3750.00", "33750.00", "39825.00"]]);
    // Issued invoices are immutable: through the API ...
    const edit = await o.client.patch(`/invoices/${draft.id}`, { notes: "changed" });
    expect([edit.statusCode, body(edit).error!.code]).toEqual([409, "invalid_state_transition"]);
    expect((await o.client.delete(`/invoices/${draft.id}`)).statusCode).toBe(409);
    // ... and in the database, even for code that bypasses the service.
    await expect(
      withTenant(env.db, o.orgId, (tx) =>
        tx.query("UPDATE invoices SET grand_total = 1 WHERE id = $1", [draft.id]),
      ),
    ).rejects.toThrow(/cannot change its financial content/);

    const pdf = await o.client.get(`/invoices/${draft.id}/pdf`);
    expect(pdf.headers["content-type"]).toBe("application/pdf");
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pdf.rawPayload.length).toBeGreaterThan(5000);

    const history = (await get(o, `/invoices/${draft.id}/history`)).map((h: any) => [h.event, h.note]);
    expect(history).toEqual([
      ["created", `From sales order ${so.number}`],
      ["issued", "Issued as INV/26-27/00001"],
    ]);
    const soHistory = (await get(o, `/sales-orders/${so.id}`)).history.map((h: any) => h.event);
    expect(soHistory).toContain("invoiced");
    const audit = body(await o.client.get("/audit-logs?entity_type=invoice")).data.map((a: any) => a.action);
    expect(audit).toEqual(expect.arrayContaining(["invoice.created", "invoice.issued"]));
  });

  it("BIL-INV-002 numbering: per financial year, configurable prefix and start, never for drafts, dates in number order", async () => {
    const o = await newOrg();
    const c = await customer(o);
    expectStatus(
      await o.client.patch("/settings/billing", { invoice_prefix: "VS", invoice_start_number: 101 }),
      200,
    );
    const a = await invoice(o, c.id, "1000");
    expect(a.number).toBe("VS/26-27/00101");
    const draft = await invoice(o, c.id, "1000", { issue: false });
    expect(draft.number).toBeNull();
    // No future dates, and no date before the latest issued invoice in the series.
    const future = await o.client.post(`/invoices/${draft.id}/issue`, { issue_date: "2026-12-15" });
    expect(body(future).error!.details[0]!.code).toBe("in_future");
    const back = await o.client.post(`/invoices/${draft.id}/issue`, { issue_date: "2026-12-10" });
    expect([back.statusCode, body(back).error!.details[0]!.code]).toEqual([422, "before_latest_invoice"]);
    // The failed attempt did not consume a number.
    const b = body(await o.client.post(`/invoices/${draft.id}/issue`, {})).data.invoice;
    expect(b.number).toBe("VS/26-27/00102");
    // Drafts can be deleted; issued invoices cannot.
    const gone = await invoice(o, c.id, "10", { issue: false });
    expect((await o.client.delete(`/invoices/${gone.id}`)).statusCode).toBe(204);
    expect((await o.client.get(`/invoices/${gone.id}`)).statusCode).toBe(404);
    // A new financial year starts a new series (1 April 2027).
    env.clock.set(new Date("2027-04-01T06:00:00Z"));
    const fy = await invoice(o, c.id, "1000");
    expect(fy.number).toBe("VS/27-28/00101");
    // Unregistered customers: at ₹50,000 or more the address must be on the invoice [CGST Rule 46(e)].
    const bare = body(
      await o.client.post("/companies", { name: "No Address Traders", region_code: "29" }),
    ).data;
    const big = await invoice(o, bare.id, "50000", { issue: false });
    const refused = await o.client.post(`/invoices/${big.id}/issue`, {});
    expect(body(refused).error!.details[0]!.code).toBe("address_required");
  });

  it("BIL-INV-003 void only while unpaid; a replacement links back; payments block voiding", async () => {
    const o = await newOrg();
    const c = await customer(o);
    const inv = await invoice(o, c.id, "2000"); // 2,360.00
    expect((await o.client.post(`/invoices/${inv.id}/void`, {})).statusCode).toBe(422);
    const voided = body(
      await o.client.post(`/invoices/${inv.id}/void`, { reason: "Wrong customer PO" }),
    ).data;
    expect(voided).toMatchObject({
      status: "void",
      void_reason: "Wrong customer PO",
      voided_on: "2026-12-14",
      number: inv.number,
    });
    expect((await o.client.post(`/invoices/${inv.id}/void`, { reason: "again" })).statusCode).toBe(409);
    const copy = body(await o.client.post(`/invoices/${inv.id}/duplicate`)).data;
    expect(copy).toMatchObject({
      status: "draft",
      replaces_invoice_id: inv.id,
      replaces_invoice_number: inv.number,
      grand_total: "2360.00",
    });
    expect((await get(o, `/invoices/${inv.id}`)).replaced_by.map((r: any) => r.id)).toEqual([copy.id]);
    // A void invoice cannot take payments.
    const p = await pay(o, c.id, "100", [{ invoice_id: inv.id, amount: "100" }]);
    expect(body(p).error!.details[0]!.code).toBe("not_open");

    const paid = await invoice(o, c.id, "1000"); // 1,180.00
    expectStatus(await pay(o, c.id, "500", [{ invoice_id: paid.id, amount: "500" }]), 201);
    const blocked = await o.client.post(`/invoices/${paid.id}/void`, { reason: "x" });
    expect(blocked.statusCode).toBe(409);
    expect(body(blocked).error!.message).toMatch(/credit note/);
  });
});

describe("payments (BIL-PAY)", () => {
  it("BIL-PAY-001 scenario 4: partial payment, outstanding balance, remaining payment, paid", async () => {
    const o = await newOrg();
    const c = await customer(o);
    const inv = await invoice(o, c.id, "10000"); // 11,800.00
    // Partial: 5,000.00 -> balance 6,800.00
    const p1 = await pay(o, c.id, "5000", [{ invoice_id: inv.id, amount: "5000" }], {
      reference: "UTR001",
      payment_date: "2026-12-12",
    });
    expectStatus(p1, 201);
    expect(body(p1).data).toMatchObject({
      number: "RCT/26-27/00001",
      amount: "5000.00",
      amount_allocated: "5000.00",
      unallocated: "0.00",
    });
    let detail = await get(o, `/invoices/${inv.id}`);
    expect(detail).toMatchObject({
      status: "partially_paid",
      amount_paid: "5000.00",
      balance_due: "6800.00",
    });
    // More than the balance is refused, and nothing is recorded.
    const over = await pay(o, c.id, "7000", [{ invoice_id: inv.id, amount: "7000" }]);
    expect(body(over).error!.details[0]!.code).toBe("exceeds_balance");
    // Remaining 6,800.00 -> paid.
    expectStatus(
      await pay(o, c.id, "6800", [{ invoice_id: inv.id, amount: "6800" }], { method: "upi" }),
      201,
    );
    detail = await get(o, `/invoices/${inv.id}`);
    expect(detail).toMatchObject({
      status: "paid",
      effective_status: "paid",
      amount_paid: "11800.00",
      balance_due: "0.00",
    });
    expect(detail.payments.map((p: any) => [p.payment_number, p.amount])).toEqual([
      ["RCT/26-27/00001", "5000.00"],
      ["RCT/26-27/00002", "6800.00"],
    ]);
    const history = (await get(o, `/invoices/${inv.id}/history`)).map((h: any) => h.event);
    expect(history).toEqual(["created", "issued", "payment_applied", "payment_applied"]);
    // Futures dates are refused for payments.
    expect(body(await pay(o, c.id, "1", [], { payment_date: "2026-12-31" })).error!.details[0]!.code).toBe(
      "in_future",
    );
  });

  it("BIL-PAY-002 overpayment stays as customer credit; it can be allocated later or refunded; reversal reopens invoices", async () => {
    const o = await newOrg();
    const c = await customer(o);
    const a = await invoice(o, c.id, "1000"); // 1,180.00
    const b = await invoice(o, c.id, "500"); // 590.00
    // 2,000.00 received, 1,180.00 to A -> 820.00 unallocated (overpayment kept as credit).
    const p = body(await pay(o, c.id, "2000", [{ invoice_id: a.id, amount: "1180" }])).data;
    expect(p).toMatchObject({ amount_allocated: "1180.00", unallocated: "820.00" });
    const tooMuch = await o.client.post(`/payments/${p.id}/allocations`, {
      allocations: [{ invoice_id: b.id, amount: "900" }],
    });
    expect(body(tooMuch).error!.details[0]!.code).toBe("exceeds_available");
    const later = body(
      await o.client.post(`/payments/${p.id}/allocations`, {
        allocations: [{ invoice_id: b.id, amount: "590" }],
      }),
    ).data;
    expect(later).toMatchObject({ amount_allocated: "1770.00", unallocated: "230.00" });
    expect((await get(o, `/invoices/${b.id}`)).status).toBe("paid");
    // Refund part of the credit: 230.00 left -> refund 200.00 -> 30.00 left.
    const refund = body(
      await o.client.post(`/payments/${p.id}/refunds`, {
        amount: "200",
        method: "bank_transfer",
        reason: "Excess paid",
      }),
    ).data;
    expect(refund).toMatchObject({ amount_refunded: "200.00", unallocated: "30.00" });
    expect(
      (await o.client.post(`/payments/${p.id}/refunds`, { amount: "31", method: "cash", reason: "x" }))
        .statusCode,
    ).toBe(422);
    // A refunded payment cannot be reversed; a fresh one can, and its invoice reopens.
    expect((await o.client.post(`/payments/${p.id}/reverse`, { reason: "x" })).statusCode).toBe(409);
    const d = await invoice(o, c.id, "100"); // 118.00
    const q = body(
      await pay(o, c.id, "118", [{ invoice_id: d.id, amount: "118" }], {
        method: "cheque",
        reference: "CHQ 445",
      }),
    ).data;
    expect((await get(o, `/invoices/${d.id}`)).status).toBe("paid");
    const reversed = body(
      await o.client.post(`/payments/${q.id}/reverse`, { reason: "Cheque bounced" }),
    ).data;
    expect(reversed).toMatchObject({
      status: "reversed",
      unallocated: "0.00",
      reversal_reason: "Cheque bounced",
    });
    expect(reversed.allocations[0].reversed_on).toBe("2026-12-14");
    expect(await get(o, `/invoices/${d.id}`)).toMatchObject({
      status: "issued",
      amount_paid: "0.00",
      balance_due: "118.00",
    });
    // Ledger rows are never deleted or rewritten.
    await expect(
      withTenant(env.db, o.orgId, (tx) =>
        tx.query("DELETE FROM payment_allocations WHERE payment_id = $1", [q.id]),
      ),
    ).rejects.toThrow();
    await expect(
      withTenant(env.db, o.orgId, (tx) => tx.query("UPDATE payments SET amount = 1 WHERE id = $1", [q.id])),
    ).rejects.toThrow(/reverse it instead/);
  });

  it("BIL-PAY-003 the Idempotency-Key replays the first response and refuses a different request", async () => {
    const o = await newOrg();
    const c = await customer(o);
    const inv = await invoice(o, c.id, "1000");
    const headers = { "idempotency-key": "pay-7f3a9c21-0001" };
    const send = (amount: string) =>
      env.app.inject({
        method: "POST",
        url: "/api/v1/payments",
        headers: {
          ...headers,
          cookie: o.client.cookieHeader(),
          "x-csrf-token": /veyra_csrf=([^;]+)/.exec(o.client.cookieHeader())![1]!,
        },
        payload: { company_id: c.id, amount, method: "upi", allocations: [{ invoice_id: inv.id, amount }] },
      });
    const first = await send("500");
    const again = await send("500");
    expectStatus(first, 201);
    expect(body(again).data.id).toBe(body(first).data.id);
    expect((await get(o, `/invoices/${inv.id}`)).amount_paid).toBe("500.00");
    const different = await send("600");
    expect([different.statusCode, body(different).error!.code]).toEqual([422, "idempotency_mismatch"]);
  });
});

describe("overdue and reminders (BIL-OVD)", () => {
  it("BIL-OVD-001 scenario 5: past the due date the invoice is overdue, keeps its balance, and a reminder is triggered once", async () => {
    const o = await newOrg();
    const c = await customer(o);
    const inv = await invoice(o, c.id, "4000", { terms: 15 }); // 4,720.00 due 2026-12-29
    expect(inv).toMatchObject({ due_date: "2026-12-29", effective_status: "issued", is_overdue: false });
    expectStatus(await pay(o, c.id, "720", [{ invoice_id: inv.id, amount: "720" }]), 201);

    // Day 16 after the due date (2027-01-14, IST).
    env.clock.set(new Date("2027-01-14T04:00:00Z"));
    const later = await get(o, `/invoices/${inv.id}`);
    expect(later).toMatchObject({
      status: "partially_paid",
      effective_status: "overdue",
      is_overdue: true,
      days_overdue: 16,
      balance_due: "4000.00",
    });
    const overdue = (await get(o, "/invoices?status=overdue")).map((i: any) => i.id);
    expect(overdue).toEqual([inv.id]);

    // Offsets −3, 1, 7, 15, 30: on day 16 the latest due offset is 15, sent once even if run twice.
    const run = body(await o.client.post("/receivables/reminders/run")).data;
    expect(run).toMatchObject({ organizations: 1, sent: 1, skipped_no_email: 0 });
    expect(body(await o.client.post("/receivables/reminders/run")).data.sent).toBe(0);
    const detail = await get(o, `/invoices/${inv.id}`);
    expect(detail.reminders.map((r: any) => [r.kind, r.offset_days, r.to_addresses, r.email_status])).toEqual(
      [["scheduled", 15, [c.email], "queued"]],
    );
    const email = await withTenant(
      env.db,
      o.orgId,
      async (tx) =>
        (await tx.query("SELECT subject, body_text FROM email_messages WHERE related_id = $1", [inv.id]))
          .rows,
    );
    expect(email[0].subject).toMatch(/^Overdue: invoice INV\/26-27\/00001 from billing-org-\d+$/);
    expect(email[0].body_text).toContain("was due on 2026-12-29 (16 days overdue)");
    expect(email[0].body_text).toContain("Balance due: INR 4000.00");
    expect(email[0].body_text).toMatch(/https:\/\/sales\.example\.test\/i\/[A-Za-z0-9_-]+/);
    // A manual reminder can always be sent.
    const manual = body(await o.client.post(`/invoices/${inv.id}/remind`, {})).data;
    expect(manual.to).toEqual([c.email]);
    // Day 31: offset 30 is due now.
    env.clock.set(new Date("2027-01-29T04:00:00Z"));
    expect(body(await o.client.post("/receivables/reminders/run")).data.sent).toBe(1);
    // Paid invoices get no reminders.
    expectStatus(await pay(o, c.id, "4000", [{ invoice_id: inv.id, amount: "4000" }]), 201);
    expect((await get(o, `/invoices/${inv.id}`)).effective_status).toBe("paid");
    expect((await o.client.post(`/invoices/${inv.id}/remind`, {})).statusCode).toBe(409);
  });
});

describe("credit notes (BIL-CN)", () => {
  it("BIL-CN-001 scenario 6: partial credit note, applied credit, outstanding balance and history", async () => {
    const o = await newOrg();
    const c = await customer(o);
    // 10 × 1,000.00 = 10,000.00 + 18% = 11,800.00
    const inv = await invoice(o, c.id, "1000", { qty: "10" });
    expectStatus(await pay(o, c.id, "3000", [{ invoice_id: inv.id, amount: "3000" }]), 201); // balance 8,800.00
    const lines = await get(o, `/invoices/${inv.id}/creditable`);
    expect(lines.map((l: any) => [l.taxable, l.creditable])).toEqual([["10000.00", "10000.00"]]);
    // Return of 2 units: 2/10 × 10,000.00 = 2,000.00 + 18% (180.00 + 180.00) = 2,360.00
    const draft = body(
      await o.client.post(`/invoices/${inv.id}/credit-notes`, {
        reason: "return",
        reason_note: "2 units returned",
        lines: [{ invoice_item_id: lines[0].invoice_item_id, quantity: "2" }],
      }),
    ).data;
    expect(draft).toMatchObject({
      status: "draft",
      number: null,
      taxable_total: "2000.00",
      tax_total: "360.00",
      grand_total: "2360.00",
    });
    expect(draft.tax_totals).toEqual([
      { type: "CGST", rate: "9", amount: "180.00" },
      { type: "SGST", rate: "9", amount: "180.00" },
    ]);
    const cn = body(await o.client.post(`/credit-notes/${draft.id}/issue`, {})).data;
    expect(cn).toMatchObject({
      status: "issued",
      number: "CN/26-27/00001",
      amount_applied: "2360.00",
      remaining: "0.00",
    });
    // Outstanding: 11,800.00 − 3,000.00 paid − 2,360.00 credited = 6,440.00
    const after = await get(o, `/invoices/${inv.id}`);
    expect(after).toMatchObject({
      status: "partially_paid",
      amount_paid: "3000.00",
      credits_applied: "2360.00",
      balance_due: "6440.00",
    });
    expect(after.credit_applications.map((a: any) => [a.credit_note_number, a.amount])).toEqual([
      ["CN/26-27/00001", "2360.00"],
    ]);
    expect((await get(o, `/invoices/${inv.id}/history`)).map((h: any) => h.event)).toEqual([
      "created",
      "issued",
      "payment_applied",
      "credit_note_issued",
      "credit_applied",
    ]);
    expect((await get(o, `/invoices/${inv.id}/creditable`))[0].creditable).toBe("8000.00");
    // Crediting more than what is left is refused.
    const over = await o.client.post(`/invoices/${inv.id}/credit-notes`, {
      reason: "discount",
      lines: [{ invoice_item_id: lines[0].invoice_item_id, amount: "8000.01" }],
    });
    expect(body(over).error!.details[0]!.code).toBe("exceeds_creditable");
    // Crediting the rest exactly: 8,000.00 + 1,440.00 = 9,440.00. Together the notes reverse the whole invoice.
    const rest = body(
      await o.client.post(`/invoices/${inv.id}/credit-notes`, { reason: "cancellation" }),
    ).data;
    expect(rest.grand_total).toBe("9440.00");
    const issued = body(await o.client.post(`/credit-notes/${rest.id}/issue`, {})).data;
    // Only 6,440.00 was due, so 3,000.00 remains as customer credit.
    expect(issued).toMatchObject({ amount_applied: "6440.00", remaining: "3000.00" });
    expect(await get(o, `/invoices/${inv.id}`)).toMatchObject({
      status: "paid",
      balance_due: "0.00",
      credits_applied: "8800.00",
    });
    expect((await o.client.post(`/invoices/${inv.id}/credit-notes`, { reason: "other" })).statusCode).toBe(
      409,
    );
    const pdf = await o.client.get(`/credit-notes/${cn.id}/pdf`);
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("BIL-CN-002 remaining credit can be applied to another invoice or refunded; applied notes cannot be voided", async () => {
    const o = await newOrg();
    const c = await customer(o);
    const paid = await invoice(o, c.id, "1000"); // 1,180.00
    expectStatus(await pay(o, c.id, "1180", [{ invoice_id: paid.id, amount: "1180" }]), 201);
    // Discount after invoicing: 500.00 + 90.00 = 590.00; nothing due, so it stays as credit.
    const item = (await get(o, `/invoices/${paid.id}/creditable`))[0];
    const cn = body(
      await o.client.post(`/invoices/${paid.id}/credit-notes`, {
        reason: "discount",
        lines: [{ invoice_item_id: item.invoice_item_id, amount: "500" }],
      }),
    ).data;
    const issued = body(await o.client.post(`/credit-notes/${cn.id}/issue`, {})).data;
    expect(issued).toMatchObject({ amount_applied: "0.00", remaining: "590.00" });
    const next = await invoice(o, c.id, "300"); // 354.00
    const other = await customer(o);
    const otherInv = await invoice(o, other.id, "100");
    const wrong = await o.client.post(`/credit-notes/${cn.id}/apply`, {
      allocations: [{ invoice_id: otherInv.id, amount: "10" }],
    });
    expect(body(wrong).error!.details[0]!.code).toBe("not_found");
    const applied = body(
      await o.client.post(`/credit-notes/${cn.id}/apply`, {
        allocations: [{ invoice_id: next.id, amount: "354" }],
      }),
    ).data;
    expect(applied).toMatchObject({ amount_applied: "354.00", remaining: "236.00" });
    expect((await get(o, `/invoices/${next.id}`)).status).toBe("paid");
    const refunded = body(
      await o.client.post(`/credit-notes/${cn.id}/refunds`, {
        amount: "236",
        method: "bank_transfer",
        reason: "Paid back",
      }),
    ).data;
    expect(refunded).toMatchObject({ amount_refunded: "236.00", remaining: "0.00" });
    expect((await o.client.post(`/credit-notes/${cn.id}/void`, { reason: "x" })).statusCode).toBe(409);
    // A fresh, unapplied note can be voided; drafts can be deleted.
    const unpaid = await invoice(o, c.id, "100");
    const v = body(await o.client.post(`/invoices/${unpaid.id}/credit-notes`, { reason: "correction" })).data;
    body(await o.client.post(`/credit-notes/${v.id}/issue`, { apply_to_invoice: false }));
    expect(
      body(await o.client.post(`/credit-notes/${v.id}/void`, { reason: "Issued by mistake" })).data.status,
    ).toBe("void");
    const d = body(await o.client.post(`/invoices/${unpaid.id}/credit-notes`, { reason: "correction" })).data;
    expect((await o.client.delete(`/credit-notes/${d.id}`)).statusCode).toBe(204);
  });
});

describe("receivables (BIL-REC)", () => {
  it("BIL-REC-001 ageing buckets, unapplied credits and a statement whose closing balance matches the open items", async () => {
    const o = await newOrg();
    const c = await customer(o);
    // Four invoices issued at different dates, all 30-day terms.
    env.clock.set(new Date("2026-08-01T06:00:00Z"));
    const old = await invoice(o, c.id, "1000"); // 1,180.00 due 2026-08-31
    env.clock.set(new Date("2026-10-20T06:00:00Z"));
    await invoice(o, c.id, "2000"); // 2,360.00 due 2026-11-19
    env.clock.set(new Date("2026-11-25T06:00:00Z"));
    await invoice(o, c.id, "500"); // 590.00 due 2026-12-25
    expectStatus(
      await pay(o, c.id, "180", [{ invoice_id: old.id, amount: "180" }], { payment_date: "2026-11-25" }),
      201,
    );
    env.clock.set(START);
    const voided = await invoice(o, c.id, "50"); // issued and voided today
    expectStatus(await o.client.post(`/invoices/${voided.id}/void`, { reason: "Duplicate" }), 200);
    expectStatus(await pay(o, c.id, "250", [], { payment_date: "2026-12-14" }), 201); // unallocated credit

    // As of 2026-12-14: old 1,000.00 is 105 days past due (90+); mid 2,360.00 is 25 days (1–30); recent 590.00 current.
    const ageing = await get(o, "/receivables/ageing");
    const row = ageing.customers.find((r: any) => r.company_id === c.id);
    expect(row).toMatchObject({
      currency: "INR",
      open_invoices: 3,
      current: "590.00",
      "1_30": "2360.00",
      "31_60": "0.00",
      "61_90": "0.00",
      "90_plus": "1000.00",
      outstanding: "3950.00",
      unapplied_credits: "250.00",
      net_balance: "3700.00",
    });
    // As of 2026-11-01 (history): old was 62 days past due and unpaid; mid was current; recent not yet issued.
    const past = (await get(o, "/receivables/ageing?as_of=2026-11-01")).customers.find(
      (r: any) => r.company_id === c.id,
    );
    expect(past).toMatchObject({
      open_invoices: 2,
      current: "2360.00",
      "61_90": "1180.00",
      outstanding: "3540.00",
      unapplied_credits: "0.00",
    });

    // Statement for Nov–Dec: opening = invoices before 1 Nov = 1,180.00 + 2,360.00 = 3,540.00
    const st = await get(o, `/companies/${c.id}/statement?from=2026-11-01&to=2026-12-14`);
    expect(st.opening_balance).toBe("3540.00");
    expect(st.entries.map((e: any) => [e.type, e.debit, e.credit, e.balance])).toEqual([
      ["invoice", "590.00", "0.00", "4130.00"],
      ["payment", "0.00", "180.00", "3950.00"],
      ["invoice", "59.00", "0.00", "4009.00"],
      ["invoice_void", "0.00", "59.00", "3950.00"],
      ["payment", "0.00", "250.00", "3700.00"],
    ]);
    // Closing balance = outstanding invoices − unapplied credits.
    expect(st).toMatchObject({
      closing_balance: "3700.00",
      outstanding_invoices: "3950.00",
      unapplied_credits: "250.00",
    });
    const csv = await o.client.get(`/companies/${c.id}/statement?from=2026-11-01&to=2026-12-14&format=csv`);
    expect(csv.headers["content-type"]).toContain("text/csv");
    expect(csv.body).toContain("Opening balance");
    expect(csv.body).toContain("3700.00");
    const pdf = await o.client.get(`/companies/${c.id}/statement?from=2026-11-01&to=2026-12-14&format=pdf`);
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
    const ageingCsv = await o.client.get("/receivables/ageing?format=csv");
    expect(ageingCsv.body.split("\r\n")[0]).toContain("90_plus");
    expect(ageing.totals).toEqual([
      expect.objectContaining({ currency: "INR", outstanding: expect.any(String) }),
    ]);
    expect(st).toMatchObject({ currency: "INR", currencies: ["INR"] });
    const summary = await get(o, `/companies/${c.id}/billing-summary`);
    expect(summary.currencies).toHaveLength(1);
    expect(summary.currencies[0]).toMatchObject({
      currency: "INR",
      outstanding: "3950.00",
      overdue: "3360.00",
      overdue_invoices: 2,
      unapplied_credits: "250.00",
      net_balance: "3700.00",
    });
    // Every invoice's cached balance equals its ledger.
    const drift = await withTenant(
      env.db,
      o.orgId,
      async (tx) =>
        (
          await tx.query(
            `SELECT i.number FROM invoices i
            WHERE i.balance_due <> i.grand_total
              - coalesce((SELECT sum(amount) FROM payment_allocations a WHERE a.invoice_id = i.id AND a.reversed_at IS NULL), 0)
              - coalesce((SELECT sum(amount) FROM credit_applications c WHERE c.invoice_id = i.id), 0)`,
          )
        ).rows,
    );
    expect(drift).toEqual([]);
  });
});

describe("concurrency (BIL-CON) — scenario 10", () => {
  it("BIL-CON-001 parallel issues get distinct, consecutive numbers; parallel payments never over-settle", async () => {
    const o = await newOrg();
    const c = await customer(o);
    const drafts = [];
    for (let i = 0; i < 12; i++) drafts.push(await invoice(o, c.id, "100", { issue: false }));
    const results = await Promise.all(drafts.map((d) => o.client.post(`/invoices/${d.id}/issue`, {})));
    for (const r of results) expectStatus(r, 200);
    const numbers = results.map((r) => body(r).data.invoice.number).sort();
    expect(numbers).toEqual(
      Array.from({ length: 12 }, (_, i) => `INV/26-27/${String(i + 1).padStart(5, "0")}`),
    );

    // Balance 1,180.00; eight concurrent payments of 200.00 each: exactly five fit (1,000.00).
    const target = await invoice(o, c.id, "1000");
    const attempts = await Promise.all(
      Array.from({ length: 8 }, () => pay(o, c.id, "200", [{ invoice_id: target.id, amount: "200" }])),
    );
    const okCount = attempts.filter((r) => r.statusCode === 201).length;
    expect(okCount).toBe(5);
    expect(
      attempts
        .filter((r) => r.statusCode === 422)
        .every((r) => body(r).error!.details[0]!.code === "exceeds_balance"),
    ).toBe(true);
    expect(await get(o, `/invoices/${target.id}`)).toMatchObject({
      amount_paid: "1000.00",
      balance_due: "180.00",
      status: "partially_paid",
    });
    // Receipt numbers are unique too.
    const receipts = (await get(o, "/payments?limit=100")).map((p: any) => p.number);
    expect(new Set(receipts).size).toBe(receipts.length);

    // A credit note and a payment racing for the same balance: the invoice never goes below zero.
    const race = await invoice(o, c.id, "100"); // 118.00
    const item = (await get(o, `/invoices/${race.id}/creditable`))[0];
    const cn = body(
      await o.client.post(`/invoices/${race.id}/credit-notes`, {
        reason: "discount",
        lines: [{ invoice_item_id: item.invoice_item_id, amount: "100" }],
      }),
    ).data;
    const [a, b] = await Promise.all([
      o.client.post(`/credit-notes/${cn.id}/issue`, {}),
      pay(o, c.id, "118", [{ invoice_id: race.id, amount: "118" }]),
    ]);
    // Whichever commits first settles the invoice; the other adapts (credit stays unapplied) or is refused.
    expectStatus(a, 200);
    expect([201, 422]).toContain(b.statusCode);
    const final = await get(o, `/invoices/${race.id}`);
    expect(final).toMatchObject({ status: "paid", balance_due: "0.00" });
    expect((Number(final.amount_paid) * 100 + Number(final.credits_applied) * 100) / 100).toBe(118);
    const note = await get(o, `/credit-notes/${cn.id}`);
    expect(note.grand_total).toBe("118.00");
    expect(note.amount_applied).toBe(b.statusCode === 201 ? "0.00" : "118.00");
  });
});

describe("access and customer links (BIL-SEC)", () => {
  it("BIL-SEC-001 reps see only their invoices; billing roles are enforced; other organizations see nothing", async () => {
    const o = await newOrg();
    const c = await customer(o);
    const rep = await addMember(env.app, o, "sales_rep", "Ravi Rep");
    const exec = await addMember(env.app, o, "billing_executive", "Bina Billing");
    const mine = await invoice(o, c.id, "100");
    expect((await rep.client.get(`/invoices/${mine.id}`)).statusCode).toBe(404);
    expect(body(await rep.client.get("/invoices")).data).toEqual([]);
    expect(
      (await rep.client.post("/payments", { company_id: c.id, amount: "1", method: "cash" })).statusCode,
    ).toBe(403);
    // Billing executives raise invoices and record payments but cannot void or reverse.
    expect((await exec.client.get(`/invoices/${mine.id}`)).statusCode).toBe(200);
    expectStatus(
      await exec.client.post("/payments", {
        company_id: c.id,
        amount: "18",
        method: "cash",
        allocations: [{ invoice_id: mine.id, amount: "18" }],
      }),
      201,
    );
    expect((await exec.client.post(`/invoices/${mine.id}/void`, { reason: "x" })).statusCode).toBe(403);
    expect((await exec.client.patch("/settings/billing", { invoice_prefix: "X" })).statusCode).toBe(403);
    // Scenario 8: another organization cannot read or touch these records by id.
    const other = await newOrg();
    expect((await other.client.get(`/invoices/${mine.id}`)).statusCode).toBe(404);
    expect((await other.client.get(`/invoices/${mine.id}/pdf`)).statusCode).toBe(404);
    expect(
      (await other.client.post("/payments", { company_id: c.id, amount: "1", method: "cash" })).statusCode,
    ).toBe(422);
    expect(
      (await other.client.post(`/invoices/${mine.id}/credit-notes`, { reason: "other" })).statusCode,
    ).toBe(404);
    expect((await other.client.get(`/companies/${c.id}/statement`)).statusCode).toBe(404);
    const theirAgeing = await get(other, "/receivables/ageing");
    expect(theirAgeing.customers).toEqual([]);
  });

  it("BIL-SEC-002 scenario 9 (invoice link): the customer sees only that invoice; revoked and unknown links fail", async () => {
    const o = await newOrg();
    const c = await customer(o);
    const inv = await invoice(o, c.id, "1000", { issue: false });
    const issued = body(await o.client.post(`/invoices/${inv.id}/issue`, { email: { to: [c.email] } })).data;
    expect(issued.email_id).toBeTruthy();
    const token = issued.share_url.split("/i/")[1];
    const anon = (url: string) => env.app.inject({ method: "GET", url: `/api/v1${url}` });
    const view = body(await anon(`/public/invoices/${token}`)).data;
    expect(view).toMatchObject({
      number: inv.number ?? issued.invoice.number,
      status: "issued",
      grand_total: "1180.00",
      balance_due: "1180.00",
    });
    expect(view.items[0]).not.toHaveProperty("product_id");
    expect(view).not.toHaveProperty("owner_member_id");
    expect(view).not.toHaveProperty("company_id");
    const pdf = await anon(`/public/invoices/${token}/pdf`);
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
    expectStatus(await pay(o, c.id, "180", [{ invoice_id: inv.id, amount: "180" }], { method: "upi" }), 201);
    expect(body(await anon(`/public/invoices/${token}`)).data).toMatchObject({
      status: "partially_paid",
      balance_due: "1000.00",
      payments: [{ amount: "180.00", method: "upi" }],
    });
    // A reminder link is new and the first link keeps working.
    const reminderUrl = body(await o.client.post(`/invoices/${inv.id}/remind`, {})).data.share_url;
    expect(reminderUrl).not.toBe(issued.share_url);
    expect((await anon(`/public/invoices/${token}`)).statusCode).toBe(200);
    // Rotating revokes every earlier link.
    const rotated = body(
      await o.client.post(`/invoices/${inv.id}/share-link`, { revoke_existing: true }),
    ).data;
    expect((await anon(`/public/invoices/${token}`)).statusCode).toBe(404);
    expect((await anon(`/public/invoices/${reminderUrl.split("/i/")[1]}`)).statusCode).toBe(404);
    expect((await anon(`/public/invoices/${rotated.share_url.split("/i/")[1]}`)).statusCode).toBe(200);
    expect((await anon(`/public/invoices/${"x".repeat(43)}`)).statusCode).toBe(404);
    // Links expire after 180 days.
    env.clock.advance(181 * DAY);
    expect((await anon(`/public/invoices/${rotated.share_url.split("/i/")[1]}`)).statusCode).toBe(404);
  });
});

describe("email delivery (BIL-EMAIL)", () => {
  async function freePort(): Promise<number> {
    return new Promise((resolve) => {
      const s = createServer();
      s.listen(0, () => {
        const port = (s.address() as { port: number }).port;
        s.close(() => resolve(port));
      });
    });
  }

  it("BIL-EMAIL-001 queued quotation and invoice emails are delivered over SMTP; failures are retried with backoff", async () => {
    const o = await newOrg();
    const c = await customer(o);
    const inv = await invoice(o, c.id, "100", { issue: false });
    expectStatus(
      await o.client.post(`/invoices/${inv.id}/issue`, { email: { to: [c.email], subject: "Your invoice" } }),
      200,
    );
    const received: { to: string; data: string }[] = [];
    const port = await freePort();
    const server = new SMTPServer({
      authOptional: true,
      disabledCommands: ["STARTTLS"],
      onData(stream, session, cb) {
        let data = "";
        stream.on("data", (chunk: Buffer) => (data += chunk.toString()));
        stream.on("end", () => {
          received.push({ to: session.envelope.rcptTo.map((r) => r.address).join(","), data });
          cb();
        });
      },
    });
    await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
    try {
      const worker = new EmailDeliveryWorker(
        env.db,
        new SmtpTransport(`smtp://127.0.0.1:${port}?ignoreTLS=true`),
        env.clock,
        {
          fromAddress: "billing@veyra.test",
        },
      );
      let total = 0;
      for (;;) {
        const r = await worker.runOnce();
        total += r.sent;
        if (r.sent + r.failed === 0) break;
      }
      expect(total).toBeGreaterThanOrEqual(1);
      const mine = received.find((m) => m.to === c.email)!;
      expect(mine.data).toContain("Subject: Your invoice");
      expect(mine.data).toMatch(/From: "billing-org-\d+" <billing@veyra\.test>/);
      const status = await withTenant(
        env.db,
        o.orgId,
        async (tx) =>
          (await tx.query("SELECT status, sent_at FROM email_messages WHERE related_id = $1", [inv.id]))
            .rows[0],
      );
      expect(status.status).toBe("sent");
      expect(status.sent_at).toBeTruthy();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    // A transport failure keeps the message queued with a retry time.
    const failing: EmailTransport = {
      name: "failing",
      send: async () => Promise.reject(new Error("connection refused")),
    };
    const inv2 = await invoice(o, c.id, "100");
    expectStatus(await o.client.post(`/invoices/${inv2.id}/send`, { to: [c.email] }), 200);
    const w2 = new EmailDeliveryWorker(env.db, failing, env.clock, { fromAddress: "billing@veyra.test" });
    expect((await w2.runOnce()).failed).toBe(1);
    const row = await withTenant(
      env.db,
      o.orgId,
      async (tx) =>
        (
          await tx.query(
            "SELECT status, attempts, last_error, next_attempt_at FROM email_messages WHERE related_id = $1",
            [inv2.id],
          )
        ).rows[0],
    );
    expect(row).toMatchObject({ status: "queued", attempts: 1, last_error: "connection refused" });
    expect(new Date(row.next_attempt_at).getTime()).toBe(START.getTime() + 60_000);
    expect((await w2.runOnce()).failed).toBe(0); // not due yet
  });
});
