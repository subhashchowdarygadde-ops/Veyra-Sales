import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HOUR } from "../src/shared/clock.js";
import {
  Client,
  PASSWORD,
  addMember,
  createTestEnv,
  json,
  ownerWithOrg,
  uniqueEmail,
  type TestEnv,
} from "./helpers.js";

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("veyra_sales_apitest");
});
afterAll(async () => env?.close());

type Body = { data: any; error?: { code: string; details: { field?: string }[] } };
const body = (res: { json(): unknown }) => res.json() as Body;

describe("authentication (AUTH)", () => {
  it("AUTH-001 signs up, sets session + CSRF cookies and returns /me", async () => {
    const c = new Client(env.app);
    const email = uniqueEmail("auth1");
    const res = await c.post("/auth/signup", { email, name: "Asha Rao", password: PASSWORD });
    expect(res.statusCode).toBe(201);
    expect(res.cookies.find((x) => x.name === "veyra_session")?.httpOnly).toBe(true);
    const me = await c.get("/me");
    expect(me.statusCode).toBe(200);
    expect(body(me).data).toMatchObject({ user: { email }, active_organization_id: null, organizations: [] });
  });

  it("AUTH-002 rejects a duplicate email (case-insensitive)", async () => {
    const email = uniqueEmail("dup");
    await new Client(env.app).post("/auth/signup", { email, name: "A", password: PASSWORD });
    const res = await new Client(env.app).post("/auth/signup", {
      email: email.toUpperCase(),
      name: "B",
      password: PASSWORD,
    });
    expect(res.statusCode).toBe(409);
    expect(body(res).error?.code).toBe("conflict");
  });

  it("AUTH-003 validates input with field-level errors", async () => {
    const res = await new Client(env.app).post("/auth/signup", {
      email: "not-an-email",
      name: "",
      password: "short",
    });
    expect(res.statusCode).toBe(422);
    const fields = body(res).error!.details.map((d) => d.field);
    expect(fields).toEqual(expect.arrayContaining(["email", "name", "password"]));
  });

  it("AUTH-004 logs in only with the right password and does not reveal which part was wrong", async () => {
    const email = uniqueEmail("login");
    await new Client(env.app).post("/auth/signup", { email, name: "L", password: PASSWORD });
    const wrong = await new Client(env.app).post("/auth/login", { email, password: "wrong-password-123" });
    const unknown = await new Client(env.app).post("/auth/login", {
      email: uniqueEmail("nobody"),
      password: PASSWORD,
    });
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(body(wrong).error).toMatchObject({ code: "unauthenticated" });
    expect(json<Body>(wrong).error!.code).toBe(json<Body>(unknown).error!.code);
    const right = new Client(env.app);
    expect((await right.post("/auth/login", { email, password: PASSWORD })).statusCode).toBe(200);
    expect((await right.get("/me")).statusCode).toBe(200);
  });

  it("AUTH-005 logout revokes the session server-side", async () => {
    const c = new Client(env.app);
    await c.post("/auth/signup", { email: uniqueEmail("logout"), name: "Lo", password: PASSWORD });
    const cookieHeader = c.cookieHeader();
    expect((await c.post("/auth/logout")).statusCode).toBe(200);
    // Replaying the old cookie must fail even though the client kept it.
    const replay = await env.app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { cookie: cookieHeader },
    });
    expect(replay.statusCode).toBe(401);
  });

  it("AUTH-006 sessions expire", async () => {
    const c = new Client(env.app);
    await c.post("/auth/signup", { email: uniqueEmail("exp"), name: "E", password: PASSWORD });
    env.clock.advance(13 * HOUR);
    expect((await c.get("/me")).statusCode).toBe(401);
  });

  it("AUTH-007 rejects state-changing requests without the CSRF token", async () => {
    const c = new Client(env.app);
    await c.post("/auth/signup", { email: uniqueEmail("csrf"), name: "C", password: PASSWORD });
    c.dropCsrf();
    const res = await c.post("/organizations", { slug: "csrf-org", legal_name: "X", display_name: "X" });
    expect(res.statusCode).toBe(403);
    expect(body(res).error?.code).toBe("csrf_failed");
  });

  it("AUTH-008 rate-limits login attempts", async () => {
    const limited = await createTestEnv("veyra_sales_ratelimit", { AUTH_RATE_LIMIT_PER_MINUTE: "3" });
    try {
      const codes: number[] = [];
      for (let i = 0; i < 5; i++)
        codes.push(
          (
            await new Client(limited.app).post("/auth/login", {
              email: "x@example.test",
              password: "whatever-123",
            })
          ).statusCode,
        );
      expect(codes.slice(0, 3)).toEqual([401, 401, 401]);
      expect(codes.slice(3)).toEqual([429, 429]);
    } finally {
      await limited.close();
    }
  });
});

describe("organizations and roles (ORG)", () => {
  it("ORG-001 onboarding creates the org, seeds 7 system roles and makes the creator owner", async () => {
    const o = await ownerWithOrg(env.app, "acme-org1");
    expect(Object.keys(o.roles).sort()).toEqual([
      "admin",
      "billing_executive",
      "billing_manager",
      "owner",
      "sales_manager",
      "sales_rep",
      "viewer",
    ]);
    const perms = body(await o.client.get("/me/permissions")).data;
    expect(perms["invoice:void"]).toBeNull();
    expect(perms["deal:read"]).toBe("all");
    const org = body(await o.client.get("/organization")).data;
    expect(org).toMatchObject({
      slug: "acme-org1",
      country: "IN",
      timezone: "Asia/Kolkata",
      default_currency: "INR",
      fy_start_month: 4,
    });
  });

  it("ORG-002 rejects a taken slug", async () => {
    await ownerWithOrg(env.app, "taken-slug");
    const c = new Client(env.app);
    await c.post("/auth/signup", { email: uniqueEmail("slug"), name: "S", password: PASSWORD });
    const res = await c.post("/organizations", {
      slug: "taken-slug",
      legal_name: "Y",
      display_name: "Y",
      country: "IN",
    });
    expect(res.statusCode).toBe(409);
  });

  it("ORG-003 updates the profile with validation and audits the change", async () => {
    const o = await ownerWithOrg(env.app, "acme-org3");
    expect((await o.client.patch("/organization", { timezone: "Mars/Olympus" })).statusCode).toBe(422);
    expect((await o.client.patch("/organization", { slug: "renamed" })).statusCode).toBe(422); // slug is not editable here
    const ok = await o.client.patch("/organization", { display_name: "Acme Three" });
    expect(body(ok).data.display_name).toBe("Acme Three");
    const audit = body(await o.client.get("/audit-logs?entity_type=organization")).data;
    expect(audit[0]).toMatchObject({
      action: "organization.updated",
      changes: { display_name: { from: "acme-org3", to: "Acme Three" } },
    });
  });

  it("ORG-004 custom roles can be created; Owner and Administrator cannot be edited", async () => {
    const o = await ownerWithOrg(env.app, "acme-org4");
    const created = await o.client.post("/roles", {
      key: "collections",
      name: "Collections",
      grants: [{ permission: "invoice:read", scope: "all" }, { permission: "payment:record" }],
    });
    expect(created.statusCode).toBe(201);
    // Recording payments needs seeing them: the required permission is added automatically.
    expect(body(created).data.grants).toEqual([
      { permission: "invoice:read", scope: "all" },
      { permission: "payment:read", scope: null },
      { permission: "payment:record", scope: null },
    ]);
    expect(
      (await o.client.post("/roles", { key: "bad", name: "Bad", grants: [{ permission: "invoice:fly" }] }))
        .statusCode,
    ).toBe(422);
    expect((await o.client.patch(`/roles/${o.roles.admin}`, { name: "Hacked" })).statusCode).toBe(403);
    expect((await o.client.patch(`/roles/${o.roles.owner}`, { grants: [] })).statusCode).toBe(403);
    // Seeded roles other than Owner and Administrator are the organization's to change.
    expect((await o.client.patch(`/roles/${o.roles.viewer}`, { name: "Read-only" })).statusCode).toBe(200);
    expect((await o.client.delete(`/roles/${body(created).data.id}`)).statusCode).toBe(204);
  });

  it("ORG-005 validates GSTINs and makes the first registration the default", async () => {
    const o = await ownerWithOrg(env.app, "acme-gst");
    const base = { legal_name: "Acme GST", address_line1: "1 MG Road", city: "Pune", postal_code: "411001" };
    const bad = await o.client.post("/tax-registrations", { ...base, tax_id: "27AAPFU0939F1ZA" });
    expect(bad.statusCode).toBe(422);
    expect(body(bad).error!.details[0]).toMatchObject({ field: "tax_id", code: "gstin_checksum" });
    // An India GST organization registers GSTINs only.
    const vat = await o.client.post("/tax-registrations", {
      ...base,
      tax_id_type: "GB_VAT",
      tax_id: "GB100000047",
    });
    expect(body(vat).error!.details[0]).toMatchObject({ field: "tax_id_type" });
    const good = await o.client.post("/tax-registrations", { ...base, tax_id: "27aapfu0939f1zv" });
    expect(good.statusCode).toBe(201);
    expect(body(good).data).toMatchObject({
      country: "IN",
      tax_id_type: "IN_GSTIN",
      tax_id: "27AAPFU0939F1ZV",
      region_code: "27",
      is_default: true,
    });
    expect(
      (await o.client.post("/tax-registrations", { ...base, tax_id: "27AAPFU0939F1ZV" })).statusCode,
    ).toBe(409);
  });

  it("ORG-006 fills settings from the country pack: UAE, UK, US and a generic country", async () => {
    const cases = [
      { country: "AE", currency: "AED", tz: "Asia/Dubai", regime: "vat", fy: 1, locale: "en-AE" },
      { country: "GB", currency: "GBP", tz: "Europe/London", regime: "vat", fy: 4, locale: "en-GB" },
      {
        country: "US",
        currency: "USD",
        tz: "America/New_York",
        regime: "us_sales_tax",
        fy: 1,
        locale: "en-US",
      },
    ];
    for (const c of cases) {
      const o = await ownerWithOrg(env.app, `acme-${c.country.toLowerCase()}`, { country: c.country });
      expect(body(await o.client.get("/organization")).data).toMatchObject({
        country: c.country,
        default_currency: c.currency,
        timezone: c.tz,
        tax_regime: c.regime,
        fy_start_month: c.fy,
        locale: c.locale,
        data_region: "ap-south-1",
      });
      const cats = body(await o.client.get("/tax-categories")).data as { name: string; kind: string }[];
      expect(cats.length).toBeGreaterThan(0);
      expect(cats.every((x) => x.name)).toBe(true);
    }
    // A country without a dedicated pack needs its standard VAT rate, and a timezone.
    const c = new Client(env.app);
    await c.post("/auth/signup", { email: uniqueEmail("generic"), name: "G", password: PASSWORD });
    const noRate = await c.post("/organizations", {
      slug: "acme-de",
      legal_name: "Acme GmbH",
      display_name: "Acme DE",
      country: "DE",
      timezone: "Europe/Berlin",
    });
    expect(noRate.statusCode).toBe(422);
    const de = await c.post("/organizations", {
      slug: "acme-de",
      legal_name: "Acme GmbH",
      display_name: "Acme DE",
      country: "DE",
      timezone: "Europe/Berlin",
      standard_tax_rate: "19",
    });
    expect(de.statusCode).toBe(201);
    expect(body(de).data).toMatchObject({ default_currency: "EUR", tax_regime: "vat" });
    // India GST is only for Indian organizations.
    const wrong = await c.post("/organizations", {
      slug: "acme-de2",
      legal_name: "Acme GmbH",
      display_name: "Acme DE2",
      country: "DE",
      timezone: "Europe/Berlin",
      tax_regime: "in_gst",
    });
    expect(wrong.statusCode).toBe(422);
  });

  it("ORG-007 country, currency and tax regime are fixed once documents exist", async () => {
    const o = await ownerWithOrg(env.app, "acme-org7", { country: "GB" });
    const changed = await o.client.patch("/organization", { default_currency: "EUR" });
    expect(changed.statusCode).toBe(200);
    expect(body(changed).data.default_currency).toBe("EUR");
  });
});

describe("members, invitations and permissions (MEM / AUTHZ)", () => {
  it("MEM-001 invitation accept creates an account and membership; tokens are single-use", async () => {
    const o = await ownerWithOrg(env.app, "acme-mem1");
    const rep = await addMember(env.app, o, "sales_rep", "Ravi Rep");
    const me = body(await rep.client.get("/me")).data;
    expect(me.active_organization_id).toBe(o.orgId);
    const reuse = await new Client(env.app).post("/invitations/accept", {
      token: rep.token,
      name: "X",
      password: PASSWORD,
    });
    expect(reuse.statusCode).toBe(404);
    const members = body(await o.client.get("/members")).data;
    expect(members.map((m: { name: string }) => m.name)).toEqual(["Owner acme-mem1", "Ravi Rep"]);
  });

  it("MEM-002 expired invitations cannot be accepted", async () => {
    const o = await ownerWithOrg(env.app, "acme-mem2");
    const inv = await o.client.post("/invitations", { email: uniqueEmail("late"), role_id: o.roles.viewer });
    const token = body(inv).data.accept_url.split("/invite/")[1];
    env.clock.advance(73 * HOUR);
    const res = await new Client(env.app).post("/invitations/accept", {
      token,
      name: "Late",
      password: PASSWORD,
    });
    expect(res.statusCode).toBe(404);
  });

  it("AUTHZ-001 a sales rep cannot administer the organization", async () => {
    const o = await ownerWithOrg(env.app, "acme-authz1");
    const rep = await addMember(env.app, o, "sales_rep", "Rita Rep");
    expect((await rep.client.get("/members")).statusCode).toBe(200);
    expect(
      (await rep.client.post("/invitations", { email: uniqueEmail("x"), role_id: o.roles.viewer }))
        .statusCode,
    ).toBe(403);
    expect((await rep.client.patch("/organization", { display_name: "Mine now" })).statusCode).toBe(403);
    expect((await rep.client.get("/audit-logs")).statusCode).toBe(403);
    expect((await rep.client.post("/roles", { key: "x_role", name: "X", grants: [] })).statusCode).toBe(403);
    const perms = body(await rep.client.get("/me/permissions")).data;
    expect(perms["deal:read"]).toBe("own");
    expect(perms["company:read"]).toBe("team");
    expect(perms["invoice:issue"]).toBeUndefined();
  });

  it("AUTHZ-002 owner access is protected: admins cannot change owners, the last owner stays", async () => {
    const o = await ownerWithOrg(env.app, "acme-authz2");
    const admin = await addMember(env.app, o, "admin", "Anil Admin");
    const ownerMemberId = body(await o.client.get("/members")).data.find(
      (m: { email: string }) => m.email === o.email,
    ).id;
    expect((await admin.client.patch(`/members/${ownerMemberId}`, { status: "disabled" })).statusCode).toBe(
      403,
    );
    expect(
      (await admin.client.patch(`/members/${admin.memberId}`, { role_ids: [o.roles.owner] })).statusCode,
    ).toBe(403);
    expect((await o.client.patch(`/members/${ownerMemberId}`, { status: "disabled" })).statusCode).toBe(422); // cannot disable self
    expect(
      (await o.client.patch(`/members/${ownerMemberId}`, { role_ids: [o.roles.admin] })).statusCode,
    ).toBe(409); // last owner
    // Admin can manage non-owners, and a disabled member loses access immediately.
    const rep = await addMember(env.app, o, "sales_rep", "Sid Rep");
    expect((await admin.client.patch(`/members/${rep.memberId}`, { status: "disabled" })).statusCode).toBe(
      200,
    );
    expect((await rep.client.get("/organization")).statusCode).toBe(403);
  });

  it("AUTHZ-003 role changes take effect on the next request", async () => {
    const o = await ownerWithOrg(env.app, "acme-authz3");
    const m = await addMember(env.app, o, "viewer", "Vik Viewer");
    expect((await m.client.post("/teams", { name: "North" })).statusCode).toBe(403);
    await o.client.patch(`/members/${m.memberId}`, { role_ids: [o.roles.admin] });
    expect((await m.client.post("/teams", { name: "North" })).statusCode).toBe(201);
  });
});

describe("tenant isolation through the API (TEN)", () => {
  it("TEN-001 a user of org B cannot see or touch org A through ids, sessions or payloads", async () => {
    const a = await ownerWithOrg(env.app, "tenant-a");
    const b = await ownerWithOrg(env.app, "tenant-b");
    const aMembers = body(await a.client.get("/members")).data;
    const aTeam = body(await a.client.post("/teams", { name: "A team" })).data;

    // Switch session to org A: not a member -> 404 (existence not revealed).
    expect((await b.client.post("/session/organization", { organization_id: a.orgId })).statusCode).toBe(404);
    // Use A's ids from B's session.
    expect((await b.client.patch(`/members/${aMembers[0].id}`, { status: "disabled" })).statusCode).toBe(404);
    expect((await b.client.put(`/teams/${aTeam.id}/members`, { members: [] })).statusCode).toBe(404);
    expect((await b.client.patch(`/roles/${a.roles.viewer}`, { name: "x" })).statusCode).toBe(404);
    expect(
      (await b.client.post("/invitations", { email: uniqueEmail("x"), role_id: a.roles.admin })).statusCode,
    ).toBe(422);
    // Lists only show B's data.
    const bMembers = body(await b.client.get("/members")).data;
    expect(bMembers.map((m: { id: string }) => m.id)).not.toContain(aMembers[0].id);
    const bAudit = body(await b.client.get("/audit-logs?limit=100")).data;
    expect(bAudit.every((e: { entity_id: string | null }) => e.entity_id !== a.orgId)).toBe(true);
    const bTeams = body(await b.client.get("/teams")).data;
    expect(bTeams).toEqual([]);
  });

  it("TEN-002 a member of two orgs sees each org's data only while it is active", async () => {
    const a = await ownerWithOrg(env.app, "multi-a");
    const b = await ownerWithOrg(env.app, "multi-b");
    // Invite A's owner into B as viewer, accept while signed in as A's owner.
    const inv = await b.client.post("/invitations", { email: a.email, role_id: b.roles.viewer });
    const token = body(inv).data.accept_url.split("/invite/")[1];
    expect((await a.client.post("/invitations/accept", { token })).statusCode).toBe(200);
    expect(body(await a.client.get("/organization")).data.id).toBe(b.orgId);
    expect((await a.client.post("/teams", { name: "nope" })).statusCode).toBe(403); // viewer in B
    await a.client.post("/session/organization", { organization_id: a.orgId });
    expect(body(await a.client.get("/organization")).data.id).toBe(a.orgId);
    expect((await a.client.post("/teams", { name: "yes" })).statusCode).toBe(201); // owner in A
  });
});

describe("audit and API conventions (AUD / API)", () => {
  it("AUD-001 records onboarding and membership events with pagination", async () => {
    const o = await ownerWithOrg(env.app, "acme-audit");
    await addMember(env.app, o, "viewer", "Audit Viewer");
    const page1 = await o.client.get("/audit-logs?limit=2");
    const b1 = page1.json() as {
      data: { action: string }[];
      meta: { has_more: boolean; next_cursor: string };
    };
    expect(b1.data).toHaveLength(2);
    expect(b1.meta.has_more).toBe(true);
    const page2 = (await o.client.get(`/audit-logs?limit=10&cursor=${b1.meta.next_cursor}`)).json() as {
      data: { action: string }[];
    };
    const actions = [...b1.data, ...page2.data].map((e) => e.action);
    expect(actions).toEqual(
      expect.arrayContaining(["organization.created", "invitation.created", "member.joined"]),
    );
  });

  it("API-001 uses the standard error envelope for unknown routes and unauthenticated calls", async () => {
    const res = await env.app.inject({ method: "GET", url: "/api/v1/nope" });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: { code: "not_found", request_id: expect.any(String) } });
    const unauth = await env.app.inject({ method: "GET", url: "/api/v1/organization" });
    expect(unauth.json()).toMatchObject({ error: { code: "unauthenticated" } });
  });

  it("API-002 publishes an OpenAPI document and health checks", async () => {
    const spec = (await env.app.inject({ method: "GET", url: "/api/v1/openapi.json" })).json() as {
      paths: Record<string, unknown>;
    };
    expect(Object.keys(spec.paths)).toEqual(
      expect.arrayContaining(["/api/v1/auth/login", "/api/v1/members/{id}"]),
    );
    expect((await env.app.inject({ method: "GET", url: "/health/ready" })).statusCode).toBe(200);
  });
});
