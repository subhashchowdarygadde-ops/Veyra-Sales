/**
 * Performance dataset (Phase 7c, docs/performance/PERFORMANCE_REPORT.md).
 *
 * Builds one large organization through the real API, the way users would, so every total, number,
 * audit row and event is produced by the application itself:
 *   6 members, 20,000 leads (CSV import), 2,000 companies with addresses and contacts, 200 products,
 *   2,000 deals, 5,000 activities, 500 quotations, 3,000 issued invoices and 2,000 payments,
 * plus four small organizations so tenant filtering is exercised. Synthetic test data for
 * measurement only; it never goes near a real database.
 *
 *   TEST_DATABASE_OWNER_URL=postgres://postgres@localhost:5432/postgres npx tsx test/perf/seed-volume.ts
 *
 * The database is veyra_sales_perf; it is dropped and re-created.
 */
import { writeFileSync } from "node:fs";
import { Client, PASSWORD, addMember, createTestEnv, json, ownerWithOrg } from "../helpers.js";

const SCALE = Number(process.env.PERF_SCALE ?? "1");
const n = (x: number) => Math.max(1, Math.round(x * SCALE));
const LEADS = n(20_000);
const COMPANIES = n(2_000);
const PRODUCTS = n(200);
const DEALS = n(2_000);
const ACTIVITIES = n(5_000);
const QUOTATIONS = n(500);
const INVOICES = n(3_000);
const PAYMENTS = n(2_000);

const CITIES = [
  "Bengaluru",
  "Mysuru",
  "Mangaluru",
  "Hubballi",
  "Belagavi",
  "Udupi",
  "Shivamogga",
  "Tumakuru",
];
const WORDS = [
  "Kaveri",
  "Tunga",
  "Bhadra",
  "Kabini",
  "Netravati",
  "Hemavati",
  "Sharavathi",
  "Arkavathi",
  "Malaprabha",
];
const pick = <T>(xs: T[], i: number) => xs[i % xs.length]!;

/** Run `count` tasks, `width` at a time. */
async function inBatches(count: number, width: number, task: (i: number) => Promise<void>) {
  for (let start = 0; start < count; start += width) {
    await Promise.all(Array.from({ length: Math.min(width, count - start) }, (_, k) => task(start + k)));
  }
}

async function must(res: { statusCode: number; body: string }, expected: number, what: string) {
  if (res.statusCode !== expected) throw new Error(`${what}: ${res.statusCode} ${res.body.slice(0, 300)}`);
}

const started = performance.now();
const env = await createTestEnv("veyra_sales_perf", {
  SESSION_TTL_HOURS: "720",
  RATE_LIMIT_PER_MINUTE: "1000000",
});
const log = (m: string) => console.log(`[${((performance.now() - started) / 1000).toFixed(0)}s] ${m}`);

// Small organizations first, so the large one is not alone in its tables.
for (let i = 0; i < 4; i++) {
  const o = await ownerWithOrg(env.app, `perf-small-${i}`);
  for (let k = 0; k < 50; k++)
    await must(
      await o.client.post("/companies", { name: `Small ${i}-${k}`, confirm_duplicate: true }),
      201,
      "company",
    );
}

const owner = await ownerWithOrg(env.app, "perf-main");
const reps = [];
for (let i = 0; i < 5; i++) reps.push(await addMember(env.app, owner, "sales_rep", `Rep ${i}`));
const memberIds = reps.map((r) => r.memberId);
const c = owner.client;
log("organizations and members");

// Leads: CSV import, 1,000 rows a call.
for (let start = 0; start < LEADS; start += 1000) {
  const rows = ["first_name,last_name,company_name,email,phone,source,city,country"];
  for (let i = start; i < Math.min(LEADS, start + 1000); i++)
    rows.push(
      `Lead${i},${pick(WORDS, i)},${pick(WORDS, i * 7)} ${i} Pvt Ltd,lead${i}@perf.test,+91 98450 ${String(10000 + (i % 90000)).padStart(5, "0")},${pick(["website", "referral", "trade show", "cold call"], i)},${pick(CITIES, i)},IN`,
    );
  await must(await c.post("/leads/import", { csv: rows.join("\n"), dry_run: false }), 200, "lead import");
}
log(`${LEADS} leads`);

const companies: string[] = [];
await inBatches(COMPANIES, 8, async (i) => {
  const res = await c.post("/companies", {
    name: `${pick(WORDS, i)} ${pick(WORDS, i * 3)} Traders ${i}`,
    region_code: "29",
    owner_member_id: pick(memberIds, i),
    confirm_duplicate: true, // similar names are expected at this volume, as in real data
  });
  await must(res, 201, "company");
  const id = json<{ data: { id: string } }>(res).data.id;
  companies[i] = id;
  await must(
    await c.post(`/companies/${id}/addresses`, {
      kind: "billing",
      line1: `${i} MG Road`,
      city: pick(CITIES, i),
      region_code: "29",
      postal_code: "560001",
      country: "IN",
      is_default: true,
    }),
    201,
    "address",
  );
  await must(
    await c.post("/contacts", {
      first_name: `Contact${i}`,
      last_name: pick(WORDS, i),
      email: `contact${i}@perf.test`,
      company_id: id,
    }),
    201,
    "contact",
  );
});
log(`${COMPANIES} companies with addresses and contacts`);

const cats = json<{ data: { id: string; name: string }[] }>(await c.get("/tax-categories")).data;
const gst18 = cats.find((x) => x.name === "GST 18%")!.id;
const products: string[] = [];
await inBatches(PRODUCTS, 8, async (i) => {
  const res = await c.post("/products", {
    name: `Product ${i}`,
    sku: `SKU-${i}`,
    type: i % 3 ? "goods" : "service",
    unit: "nos",
    selling_price: `${100 + (i % 50) * 25}.00`,
    tax_category_id: gst18,
  });
  await must(res, 201, "product");
  products[i] = json<{ data: { id: string } }>(res).data.id;
});
log(`${PRODUCTS} products`);

const pipeline = json<{ data: { stages: { id: string; kind: string }[] }[] }>(await c.get("/pipelines"))
  .data[0]!;
const openStages = pipeline.stages.filter((s) => s.kind === "open").map((s) => s.id);
await inBatches(DEALS, 8, async (i) => {
  const res = await c.post("/deals", {
    name: `Deal ${i}`,
    company_id: pick(companies, i),
    value: `${10_000 + (i % 40) * 2_500}.00`,
    owner_member_id: pick(memberIds, i),
  });
  await must(res, 201, "deal");
  const id = json<{ data: { id: string } }>(res).data.id;
  if (i % 4 === 1)
    await must(await c.post(`/deals/${id}/move`, { stage_id: pick(openStages, i) }), 200, "move");
});
log(`${DEALS} deals`);

await inBatches(ACTIVITIES, 8, async (i) => {
  await must(
    await c.post("/activities", {
      type: pick(["call", "meeting", "task", "follow_up"], i),
      title: `Activity ${i}`,
      company_id: pick(companies, i),
      due_at: new Date(Date.UTC(2026, 11, 1 + (i % 28), 4 + (i % 8))).toISOString(),
      assigned_member_id: pick(memberIds, i),
    }),
    201,
    "activity",
  );
});
log(`${ACTIVITIES} activities`);

const line = (i: number) => ({ product_id: pick(products, i), quantity: `${1 + (i % 5)}` });
await inBatches(QUOTATIONS, 8, async (i) => {
  await must(
    await c.post("/quotations", { company_id: pick(companies, i), items: [line(i), line(i + 1)] }),
    201,
    "quotation",
  );
});
log(`${QUOTATIONS} quotations`);

const invoices: { id: string; company: string; total: string }[] = [];
await inBatches(INVOICES, 8, async (i) => {
  const company = pick(companies, i);
  const res = await c.post("/invoices", { company_id: company, payment_terms_days: 30, items: [line(i)] });
  await must(res, 201, "invoice");
  invoices[i] = { id: json<{ data: { id: string } }>(res).data.id, company, total: "" };
});
// Invoice numbers follow issue dates, so issue in date order: spread over 1 Jan to 30 Nov 2026.
for (let i = 0; i < INVOICES; i++) {
  const day = new Date(Date.UTC(2026, 0, 1) + Math.floor((i * 333) / INVOICES) * 86_400_000);
  const issued = await c.post(`/invoices/${invoices[i]!.id}/issue`, {
    issue_date: day.toISOString().slice(0, 10),
  });
  await must(issued, 200, "issue");
  invoices[i]!.total = json<{ data: { invoice: { grand_total: string } } }>(issued).data.invoice.grand_total;
}
log(`${INVOICES} invoices issued`);

await inBatches(PAYMENTS, 8, async (i) => {
  const inv = invoices[i]!;
  await must(
    await c.post("/payments", {
      company_id: inv.company,
      amount: inv.total,
      method: "bank_transfer",
      allocations: [{ invoice_id: inv.id, amount: inv.total }],
    }),
    201,
    "payment",
  );
});
log(`${PAYMENTS} payments`);

// Credentials for the load test (test-only data; the password is the test suite's).
writeFileSync(
  "/tmp/veyra-perf.json",
  JSON.stringify({
    email: owner.email,
    password: PASSWORD,
    rep: reps[0]!.email,
    company: companies[0],
    invoice: invoices[0]!.id,
  }),
);
await new Client(env.app).post("/auth/logout");
await env.close();
log("done");
