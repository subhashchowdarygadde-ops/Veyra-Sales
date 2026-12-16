/**
 * Load test (Phase 7c, docs/performance/PERFORMANCE_REPORT.md). Run after seed-volume.ts:
 *
 *   TEST_DATABASE_OWNER_URL=postgres://postgres@localhost:5432/postgres npx tsx test/perf/load-test.ts
 *
 * Starts the real API server (production code path, HTTP, connection pool) against the
 * veyra_sales_perf database, signs in as the owner and as a sales rep, and drives each screen's
 * main request with autocannon: PERF_CONNECTIONS concurrent clients (default 10) for
 * PERF_SECONDS each (default 10), after timing three dry-run imports of 1,000 leads. Prints a table
 * and writes /tmp/veyra-perf-results.json. PERF_ONLY_IMPORT=1 skips the autocannon scenarios.
 */
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import autocannon from "autocannon";
import { testUrls } from "../../../../database/tests/helpers.js";

const PORT = 4300;
const BASE = `http://127.0.0.1:${PORT}`;
const CONNECTIONS = Number(process.env.PERF_CONNECTIONS ?? "10");
const SECONDS = Number(process.env.PERF_SECONDS ?? "10");
const creds = JSON.parse(readFileSync("/tmp/veyra-perf.json", "utf8")) as {
  email: string;
  password: string;
  rep: string;
  company: string;
  invoice: string;
};

// A server left on the port from an earlier run would be measured instead of this code.
if (
  await fetch(`${BASE}/health/live`).then(
    () => true,
    () => false,
  )
)
  throw new Error(`port ${PORT} is already in use: stop the earlier server first`);

const server = spawn("npx", ["tsx", "src/server.ts"], {
  cwd: new URL("../..", import.meta.url).pathname,
  env: {
    ...process.env,
    NODE_ENV: "test",
    DATABASE_URL: testUrls("veyra_sales_perf").app,
    API_PORT: String(PORT),
    SESSION_SECRET: "perf-session-secret-perf-session-secret-0123456789",
    LOG_LEVEL: "error",
    RATE_LIMIT_PER_MINUTE: "100000000",
    AUTH_RATE_LIMIT_PER_MINUTE: "1000",
    DB_POOL_MAX: "10",
    JOBS_ENABLED: "false",
  },
  stdio: ["ignore", "inherit", "inherit"],
  // Its own process group, so stopping it also stops the node process npx starts.
  detached: true,
});

async function waitForServer() {
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`${BASE}/health/ready`)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("server did not start");
}

async function signIn(email: string) {
  const res = await fetch(`${BASE}/api/v1/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: creds.password }),
  });
  if (!res.ok) throw new Error(`login ${email}: ${res.status} ${await res.text()}`);
  const cookies = res.headers.getSetCookie().map((c) => c.split(";")[0]!);
  const csrf = cookies.find((c) => c.startsWith("veyra_csrf="))!.split("=")[1]!;
  return { cookie: cookies.join("; "), csrf };
}

interface Scenario {
  name: string;
  method?: "GET" | "POST";
  path: string;
  body?: unknown;
  as?: "owner" | "rep";
}

interface Result {
  name: string;
  as: string;
  requests: number;
  rps: number;
  p50: number;
  p90: number;
  p99: number;
  max: number;
  errors: number;
  non2xx: number;
}

await waitForServer();
const owner = await signIn(creds.email);
const rep = await signIn(creds.rep);
const pipelines = (await (
  await fetch(`${BASE}/api/v1/pipelines`, { headers: { cookie: owner.cookie } })
).json()) as { data: { id: string }[] };
const tax = (await (
  await fetch(`${BASE}/api/v1/tax-categories`, { headers: { cookie: owner.cookie } })
).json()) as { data: { id: string; name: string }[] };
const gst18 = tax.data.find((t) => t.name === "GST 18%")!.id;

const scenarios: Scenario[] = [
  { name: "Leads list (50)", path: "/api/v1/leads?limit=50" },
  { name: "Leads search", path: "/api/v1/leads?q=Kabini&limit=50" },
  { name: "Leads list, sales rep (own)", path: "/api/v1/leads?limit=50", as: "rep" },
  { name: "Companies list (50)", path: "/api/v1/companies?limit=50" },
  { name: "Company overview", path: `/api/v1/companies/${creds.company}/overview` },
  { name: "Deals list (50)", path: "/api/v1/deals?limit=50" },
  { name: "Pipeline board", path: `/api/v1/pipelines/${pipelines.data[0]!.id}/board` },
  { name: "Activities list (50)", path: "/api/v1/activities?limit=50" },
  { name: "Invoices list (50)", path: "/api/v1/invoices?limit=50" },
  { name: "Invoice detail", path: `/api/v1/invoices/${creds.invoice}` },
  { name: "Payments list (50)", path: "/api/v1/payments?limit=50" },
  { name: "Receivables ageing", path: "/api/v1/receivables/ageing" },
  { name: "Dashboard, owner", path: "/api/v1/dashboard?from=2026-01-01&to=2026-12-31" },
  { name: "Dashboard, sales rep", path: "/api/v1/dashboard?from=2026-01-01&to=2026-12-31", as: "rep" },
  {
    name: "Report: invoice register (year)",
    path: "/api/v1/reports/invoice_register?from=2026-01-01&to=2026-12-31",
  },
  { name: "Report: pipeline", path: "/api/v1/reports/pipeline" },
  {
    name: "Report: customer revenue (year)",
    path: "/api/v1/reports/customer_revenue?from=2026-01-01&to=2026-12-31",
  },
  { name: "Report: ageing", path: "/api/v1/reports/ageing" },
  { name: "Unread notifications count", path: "/api/v1/notifications/unread-count" },
  {
    name: "Invoice totals preview (POST)",
    method: "POST",
    path: "/api/v1/invoices/preview",
    body: {
      company_id: creds.company,
      items: [
        { name: "Service", quantity: "3", unit_price: "1250.00", tax_category_id: gst18 },
        { name: "Goods", quantity: "10", unit_price: "99.90", tax_category_id: gst18 },
      ],
    },
  },
];

/**
 * Lead import: a dry run of 1,000 new rows runs every row's validation and duplicate checks (email
 * against open leads and contacts, phone against open leads) without writing, so it can be repeated.
 */
async function timeImport() {
  const rows = ["first_name,last_name,company_name,email,phone,source,city,country"];
  for (let i = 0; i < 1000; i++)
    rows.push(
      `Bench${i},Row,Bench ${i} Pvt Ltd,bench${i}@perf.test,+91 99000 ${String(10000 + i)},website,Pune,IN`,
    );
  const started = performance.now();
  const res = await fetch(`${BASE}/api/v1/leads/import`, {
    method: "POST",
    headers: { cookie: owner.cookie, "x-csrf-token": owner.csrf, "content-type": "application/json" },
    body: JSON.stringify({ csv: rows.join("\n"), dry_run: true }),
  });
  const ms = Math.round(performance.now() - started);
  const body = (await res.json()) as { data?: { summary?: { valid?: number } } };
  if (!res.ok || body.data?.summary?.valid !== 1000)
    throw new Error(`import dry run: ${res.status} ${JSON.stringify(body).slice(0, 300)}`);
  return ms;
}

const results: Result[] = [];
let importMs: number[];
try {
  importMs = [await timeImport(), await timeImport(), await timeImport()];
  console.log(`Lead import dry run, 1,000 rows: ${importMs.join(" ms, ")} ms`);
  for (const s of process.env.PERF_ONLY_IMPORT ? [] : scenarios) {
    const who = s.as === "rep" ? rep : owner;
    const r = await autocannon({
      url: BASE + s.path,
      method: s.method ?? "GET",
      connections: CONNECTIONS,
      duration: SECONDS,
      headers: {
        cookie: who.cookie,
        ...(s.method === "POST" ? { "x-csrf-token": who.csrf, "content-type": "application/json" } : {}),
      },
      body: s.body ? JSON.stringify(s.body) : undefined,
    });
    const row: Result = {
      name: s.name,
      as: s.as ?? "owner",
      requests: r.requests.total,
      rps: Math.round(r.requests.average),
      p50: r.latency.p50,
      p90: r.latency.p90,
      p99: r.latency.p99,
      max: r.latency.max,
      errors: r.errors + r.timeouts,
      non2xx: r.non2xx,
    };
    results.push(row);
    console.log(
      `${row.name.padEnd(36)} ${String(row.rps).padStart(5)} req/s  p50 ${String(row.p50).padStart(4)} ms  p90 ${String(row.p90).padStart(4)} ms  p99 ${String(row.p99).padStart(5)} ms  errors ${row.errors + row.non2xx}`,
    );
  }
} finally {
  try {
    process.kill(-server.pid!, "SIGTERM");
  } catch {
    server.kill("SIGTERM");
  }
}
writeFileSync(
  "/tmp/veyra-perf-results.json",
  JSON.stringify(
    { connections: CONNECTIONS, seconds: SECONDS, import_dry_run_1000_ms: importMs, results },
    null,
    2,
  ),
);
