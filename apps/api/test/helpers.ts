import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { freshDatabase } from "../../../database/tests/helpers.js";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config/env.js";
import { TestClock } from "../src/shared/clock.js";
import { createPool, type Db } from "../src/shared/db.js";

export interface TestEnv {
  app: FastifyInstance;
  db: Db;
  clock: TestClock;
  close(): Promise<void>;
}

export async function createTestEnv(
  dbName: string,
  overrides: Record<string, string> = {},
): Promise<TestEnv> {
  const urls = await freshDatabase(dbName);
  const config = loadConfig({
    NODE_ENV: "test",
    DATABASE_URL: urls.app,
    SESSION_SECRET: "test-session-secret-test-session-secret-0123456789",
    LOG_LEVEL: "silent",
    AUTH_RATE_LIMIT_PER_MINUTE: "1000",
    RATE_LIMIT_PER_MINUTE: "10000",
    // Many tests move the clock by hours or days between requests of one signed-in user. The idle
    // limit is tested on its own in security.test.ts (SEC-002), which sets it back to 60 minutes.
    SESSION_IDLE_MINUTES: "1000000",
    ...overrides,
  });
  const db = createPool(config.DATABASE_URL, 5);
  const clock = new TestClock();
  const app = await buildApp({ config, db, clock });
  return {
    app,
    db,
    clock,
    async close() {
      await app.close();
      await db.end();
    },
  };
}

/** A tiny cookie-jar client so tests behave like a browser (session + CSRF cookies). */
export class Client {
  private cookies = new Map<string, string>();
  /** `csrfCookie` is "veyra_portal_csrf" for a customer portal client. */
  constructor(
    private readonly app: FastifyInstance,
    private readonly csrfCookie = "veyra_csrf",
  ) {}

  async request(
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
    url: string,
    body?: unknown,
  ): Promise<LightMyRequestResponse> {
    const headers: Record<string, string> = {};
    if (this.cookies.size) headers.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    const csrf = this.cookies.get(this.csrfCookie);
    if (csrf && method !== "GET") headers["x-csrf-token"] = csrf;
    const res = await this.app.inject({
      method,
      url: `/api/v1${url}`,
      headers,
      ...(body !== undefined ? { payload: body as object } : {}),
    });
    for (const c of res.cookies) {
      if (
        c.value === "" ||
        (c.maxAge !== undefined && c.maxAge <= 0) ||
        (c.expires && c.expires.getTime() < Date.now())
      )
        this.cookies.delete(c.name);
      else this.cookies.set(c.name, c.value);
    }
    return res;
  }

  get = (url: string) => this.request("GET", url);
  post = (url: string, body?: unknown) => this.request("POST", url, body ?? {});
  patch = (url: string, body: unknown) => this.request("PATCH", url, body);
  put = (url: string, body: unknown) => this.request("PUT", url, body);
  delete = (url: string) => this.request("DELETE", url);

  cookieHeader(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  dropCsrf() {
    this.cookies.delete(this.csrfCookie);
  }
}

export const json = <T = Record<string, unknown>>(res: LightMyRequestResponse): T => res.json() as T;

let counter = 0;
export const uniqueEmail = (prefix: string) =>
  `${prefix.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.${Date.now()}.${counter++}@example.test`;

export const PASSWORD = "correct-horse-battery";

/**
 * Sign up a user and create an organization; returns the logged-in client and ids.
 * The organization is in India unless `org` says otherwise (country, tax_regime, ...).
 */
export async function ownerWithOrg(app: FastifyInstance, slug: string, org: Record<string, unknown> = {}) {
  const client = new Client(app);
  const email = uniqueEmail(slug);
  const signup = await client.post("/auth/signup", { email, name: `Owner ${slug}`, password: PASSWORD });
  if (signup.statusCode !== 201) throw new Error(`signup failed: ${signup.body}`);
  const created = await client.post("/organizations", {
    slug,
    legal_name: `${slug} Pvt Ltd`,
    display_name: slug,
    country: "IN",
    ...org,
  });
  if (created.statusCode !== 201) throw new Error(`org failed: ${created.body}`);
  const roles = json<{ data: { id: string; key: string }[] }>(await client.get("/roles")).data;
  return {
    client,
    email,
    orgId: json<{ data: { id: string } }>(created).data.id,
    roles: Object.fromEntries(roles.map((r) => [r.key, r.id])),
  };
}

/** Invite `email` with `roleKey` and accept as a brand-new account. */
export async function addMember(
  app: FastifyInstance,
  owner: Awaited<ReturnType<typeof ownerWithOrg>>,
  roleKey: string,
  name: string,
) {
  const email = uniqueEmail(name);
  const inv = await owner.client.post("/invitations", { email, role_id: owner.roles[roleKey] });
  if (inv.statusCode !== 201) throw new Error(`invite failed: ${inv.body}`);
  const token = json<{ data: { accept_url: string } }>(inv).data.accept_url.split("/invite/")[1];
  const client = new Client(app);
  const accept = await client.post("/invitations/accept", { token, name, password: PASSWORD });
  if (accept.statusCode !== 200) throw new Error(`accept failed: ${accept.body}`);
  return { client, email, memberId: json<{ data: { member_id: string } }>(accept).data.member_id, token };
}
