/**
 * Organization-managed access control (docs/security/ACCESS_CONTROL.md): custom roles, module
 * permissions, record access, bulk invitations, invitation lifecycle, user management, escalation
 * guard and tenant isolation. Test ids ACC-xxx are listed in docs/testing/TEST_REPORT.md.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HOUR } from "../src/shared/clock.js";
import { withTenant } from "../src/shared/db.js";
import {
  PERMISSION_CATALOGUE,
  cataloguePermissionKeys,
} from "../src/modules/organization/domain/permission-catalogue.js";
import { ROLE_TEMPLATES, SYSTEM_ROLES } from "../src/modules/organization/domain/default-roles.js";
import {
  isSharedMailbox,
  parseInvitationCsv,
  parsePastedEmails,
} from "../src/modules/organization/domain/invitation-input.js";
import {
  Client,
  PASSWORD,
  addMember,
  createTestEnv,
  ownerWithOrg,
  uniqueEmail,
  type TestEnv,
} from "./helpers.js";

const body = (res: { json(): unknown }) => res.json() as { data: any; error?: any };

let env: TestEnv;
let n = 0;
const newOrg = () => ownerWithOrg(env.app, `acc-${Date.now() % 100000}-${n++}`);

beforeAll(async () => {
  env = await createTestEnv("veyra_sales_test_access");
});
afterAll(async () => env.close());

/** Invitation emails queued in an organization, newest last. */
async function invitationEmails(orgId: string) {
  return withTenant(
    env.db,
    orgId,
    async (tx) =>
      (
        await tx.query<{
          to_addresses: string[];
          subject: string;
          body_text: string;
          body_html: string;
          reply_to: string;
          related_id: string;
        }>(
          "SELECT to_addresses, subject, body_text, body_html, reply_to, related_id FROM email_messages WHERE related_type = 'invitation' ORDER BY created_at, id",
        )
      ).rows,
  );
}
const tokenFrom = (text: string) => /\/invite\/([A-Za-z0-9_-]+)/.exec(text)![1]!;

describe("permission catalogue and templates (ACC-CAT)", () => {
  it("ACC-CAT-001 every permission is in exactly one plain-language module action, and every action is enforced", async () => {
    const o = await newOrg();
    const all = body(await o.client.get("/permissions"))
      .data.map((p: any) => p.key)
      .sort();
    expect(cataloguePermissionKeys().sort()).toEqual(all);
    const owners = new Map<string, string>();
    for (const m of PERMISSION_CATALOGUE)
      for (const a of m.actions)
        for (const p of a.permissions) {
          expect(owners.has(p), `${p} appears in ${owners.get(p)} and ${m.key}`).toBe(false);
          owners.set(p, m.key);
          // No permission codes in what people read.
          expect(a.label).not.toMatch(/[a-z_]+:[a-z_]+/);
          expect(a.description).not.toMatch(/[a-z_]+:[a-z_]+/);
        }
    const cat = body(await o.client.get("/access/catalogue")).data;
    expect(cat.modules.map((m: any) => m.label)).toEqual(
      expect.arrayContaining([
        "Dashboard",
        "Leads",
        "Contacts",
        "Companies / Accounts",
        "Deals / Opportunities",
        "Sales Pipeline",
        "Tasks and Activities",
        "Products and Services",
        "Quotations",
        "Invoices",
        "Payments",
        "Reports and Analytics",
        "Settings",
        "User Management",
      ]),
    );
    expect(
      cat.modules.find((m: any) => m.key === "leads").actions.find((a: any) => a.key === "view").scoped,
    ).toBe(true);
    expect(cat.modules.find((m: any) => m.key === "settings").actions.every((a: any) => !a.scoped)).toBe(
      true,
    );
    expect(cat.scopes.map((s: any) => s.key)).toEqual(["own", "team", "all"]);
    expect(cat.templates.map((t: any) => t.name)).toEqual(
      expect.arrayContaining([
        "Sales Administrator",
        "Sales Manager",
        "Regional Sales Manager",
        "Sales Representative",
        "Account Executive",
        "Sales Operations",
        "Finance & Billing",
        "Read-only User",
      ]),
    );
  });

  it("ACC-CAT-002 every template only uses known permissions and builds a valid role", async () => {
    const o = await newOrg();
    const known = new Set(cataloguePermissionKeys());
    for (const t of [...SYSTEM_ROLES, ...ROLE_TEMPLATES])
      if (t.grants !== "*")
        for (const k of Object.keys(t.grants)) expect(known.has(k), `${t.key}: ${k}`).toBe(true);
    const tpl = body(await o.client.get("/access/catalogue")).data.templates;
    for (const t of tpl) {
      const res = await o.client.post("/roles", {
        name: `T ${t.name}`,
        grants: t.grants,
        template_key: t.key,
      });
      expect(res.statusCode, `${t.key}: ${res.body}`).toBe(201);
    }
  });

  it("ACC-CAT-003 parses pasted lists and CSV files, and spots shared mailboxes", () => {
    expect(
      parsePastedEmails('asha@acme.in, Ravi Kumar <RAVI@acme.in>; "Rao, K" <k@acme.in>\nbad-entry'),
    ).toEqual([
      { row: 1, email: "asha@acme.in", name: null, role: null },
      { row: 2, email: "ravi@acme.in", name: "Ravi Kumar", role: null },
      { row: 3, email: "k@acme.in", name: "Rao, K", role: null },
      { row: 4, email: "bad-entry", name: null, role: null },
    ]);
    expect(
      parseInvitationCsv("First name,Last name,Email,Role\nAsha,Iyer,asha@acme.in,Sales Manager\n"),
    ).toEqual([{ row: 2, email: "asha@acme.in", name: "Asha Iyer", role: "Sales Manager" }]);
    expect(parseInvitationCsv("Asha Iyer,asha@acme.in\nravi@acme.in")).toEqual([
      { row: 1, email: "asha@acme.in", name: "Asha Iyer", role: null },
      { row: 2, email: "ravi@acme.in", name: null, role: null },
    ]);
    expect(["sales-team@acme.in", "info@acme.in", "all.staff@acme.in"].every(isSharedMailbox)).toBe(true);
    expect(["ravi.sales@acme.in", "asha@acme.in"].some(isSharedMailbox)).toBe(false);
  });
});

describe("custom roles (ACC-ROLE)", () => {
  it("ACC-ROLE-001 creates a role from a name and module actions; the key is internal; names are unique", async () => {
    const o = await newOrg();
    const res = await o.client.post("/roles", {
      name: "Regional Sales Manager — West",
      description: "West region",
      grants: [
        { permission: "lead:write", scope: "team" },
        { permission: "lead:assign", scope: "team" },
        { permission: "crm:export" },
      ],
    });
    expect(res.statusCode).toBe(201);
    const role = body(res).data;
    expect(role.key).toBe("regional_sales_manager_west");
    expect(role).toMatchObject({ status: "active", is_system: false, member_count: 0 });
    // Required actions are added with the same record access: editing team leads needs seeing them.
    expect(role.grants).toEqual([
      { permission: "crm:export", scope: null },
      { permission: "lead:assign", scope: "team" },
      { permission: "lead:read", scope: "team" },
      { permission: "lead:write", scope: "team" },
    ]);
    const dup = await o.client.post("/roles", { name: "regional sales manager — west", grants: [] });
    expect(dup.statusCode).toBe(409);
    expect(body(dup).error.message).toBe("A role with this name already exists");
  });

  it("ACC-ROLE-002 edits permissions in place; holders get the new access on their very next request", async () => {
    const o = await newOrg();
    const role = body(
      await o.client.post("/roles", {
        name: "Lead desk",
        grants: [{ permission: "lead:read", scope: "all" }],
      }),
    ).data;
    const m = await addMember(env.app, { ...o, roles: { ...o.roles, desk: role.id } }, "desk", "Desk Person");
    expect((await m.client.get("/leads")).statusCode).toBe(200);
    expect((await m.client.post("/leads", { first_name: "Nope" })).statusCode).toBe(403);
    expect(body(await o.client.get("/roles")).data.find((r: any) => r.id === role.id).member_count).toBe(1);

    const upd = await o.client.patch(`/roles/${role.id}`, {
      grants: [
        { permission: "lead:write", scope: "own" },
        { permission: "lead:read", scope: "all" },
      ],
    });
    expect(upd.statusCode).toBe(200);
    expect((await m.client.post("/leads", { first_name: "Now allowed" })).statusCode).toBe(201);
    expect(body(await m.client.get("/me/permissions")).data).toMatchObject({
      "lead:write": "own",
      "lead:read": "all",
    });

    await o.client.patch(`/roles/${role.id}`, { grants: [] });
    expect((await m.client.get("/leads")).statusCode).toBe(403);
  });

  it("ACC-ROLE-003 duplicates, deactivates, reactivates and deletes roles safely", async () => {
    const o = await newOrg();
    const copy = body(await o.client.post(`/roles/${o.roles.sales_rep}/duplicate`, {})).data;
    expect(copy.name).toBe("Copy of Sales Representative");
    const original = body(await o.client.get(`/roles/${o.roles.sales_rep}`)).data;
    expect(copy.grants).toEqual(original.grants);
    expect(body(await o.client.post(`/roles/${o.roles.admin}/duplicate`, {})).data.name).toBe(
      "Copy of Administrator",
    );

    // In use: cannot be deactivated or deleted.
    const m = await addMember(env.app, { ...o, roles: { ...o.roles, copy: copy.id } }, "copy", "Copy Holder");
    const blocked = await o.client.post(`/roles/${copy.id}/deactivate`);
    expect(blocked.statusCode).toBe(409);
    expect(body(blocked).error.message).toMatch(/1 person has this role/);
    expect((await o.client.delete(`/roles/${copy.id}`)).statusCode).toBe(409);

    // Move the person, then deactivate: the role disappears from what can be assigned.
    await o.client.patch(`/members/${m.memberId}`, { role_ids: [o.roles.viewer] });
    const off = await o.client.post(`/roles/${copy.id}/deactivate`);
    expect(body(off).data.status).toBe("inactive");
    const invite = await o.client.post("/invitations", { email: uniqueEmail("x"), role_id: copy.id });
    expect(invite.statusCode).toBe(422);
    expect((await o.client.patch(`/members/${m.memberId}`, { role_ids: [copy.id] })).statusCode).toBe(422);
    // A role with invitation history cannot be deleted, only deactivated.
    expect(body(await o.client.delete(`/roles/${copy.id}`)).error.message).toMatch(/Deactivate it instead/);
    expect(body(await o.client.post(`/roles/${copy.id}/reactivate`)).data.status).toBe("active");

    const unused = body(await o.client.post("/roles", { name: "Temp", grants: [] })).data;
    expect((await o.client.delete(`/roles/${unused.id}`)).statusCode).toBe(204);
    // Locked roles.
    expect((await o.client.post(`/roles/${o.roles.owner}/deactivate`)).statusCode).toBe(403);
    expect((await o.client.delete(`/roles/${o.roles.admin}`)).statusCode).toBe(403);
  });
});

describe("record access and enforcement (ACC-SCOPE)", () => {
  it("ACC-SCOPE-001 own / team / all access is applied by the API for a custom role", async () => {
    const o = await newOrg();
    const own = body(
      await o.client.post("/roles", {
        name: "Own leads",
        grants: [{ permission: "lead:write", scope: "own" }],
      }),
    ).data;
    const team = body(
      await o.client.post("/roles", {
        name: "Team leads",
        grants: [{ permission: "lead:write", scope: "team" }],
      }),
    ).data;
    const roles = { ...o.roles, own: own.id, team: team.id };
    const a = await addMember(env.app, { ...o, roles }, "own", "Rep A");
    const b = await addMember(env.app, { ...o, roles }, "own", "Rep B");
    const c = await addMember(env.app, { ...o, roles }, "own", "Rep C");
    const lead = await addMember(env.app, { ...o, roles }, "team", "Team Lead");
    const south = body(await o.client.post("/teams", { name: "South" })).data;
    await o.client.put(`/teams/${south.id}/members`, {
      members: [
        { member_id: a.memberId, is_manager: false },
        { member_id: b.memberId, is_manager: false },
        { member_id: lead.memberId, is_manager: true },
      ],
    });
    const la = body(await a.client.post("/leads", { first_name: "A lead" })).data;
    const lb = body(await b.client.post("/leads", { first_name: "B lead" })).data;
    const lc = body(await c.client.post("/leads", { first_name: "C lead" })).data;

    const ids = async (cl: Client) =>
      body(await cl.get("/leads"))
        .data.map((l: any) => l.id)
        .sort();
    expect(await ids(a.client)).toEqual([la.id]);
    expect(await ids(lead.client)).toEqual([la.id, lb.id].sort());
    expect(await ids(o.client)).toEqual([la.id, lb.id, lc.id].sort());
    // Outside their access a record does not exist for them, even by direct URL.
    expect((await a.client.get(`/leads/${lb.id}`)).statusCode).toBe(404);
    expect((await lead.client.patch(`/leads/${lc.id}`, { first_name: "X" })).statusCode).toBe(404);
  });

  it("ACC-SCOPE-002 assigning records to others needs the Assign action, limited by its record access", async () => {
    const o = await newOrg();
    const noAssign = body(
      await o.client.post("/roles", {
        name: "No assign",
        grants: [{ permission: "lead:write", scope: "team" }],
      }),
    ).data;
    const teamAssign = body(
      await o.client.post("/roles", {
        name: "Team assign",
        grants: [
          { permission: "lead:write", scope: "team" },
          { permission: "lead:assign", scope: "team" },
        ],
      }),
    ).data;
    const roles = { ...o.roles, na: noAssign.id, ta: teamAssign.id };
    const x = await addMember(env.app, { ...o, roles }, "na", "No Assigner");
    const y = await addMember(env.app, { ...o, roles }, "ta", "Team Assigner");
    const mate = await addMember(env.app, { ...o, roles }, "sales_rep", "Team Mate");
    const outsider = await addMember(env.app, { ...o, roles }, "sales_rep", "Outsider");
    const t = body(await o.client.post("/teams", { name: "North" })).data;
    await o.client.put(`/teams/${t.id}/members`, {
      members: [x, y, mate].map((m) => ({ member_id: m.memberId, is_manager: false })),
    });
    // Creating for yourself is fine; handing to a teammate needs Assign.
    expect((await x.client.post("/leads", { first_name: "Mine" })).statusCode).toBe(201);
    const denied = await x.client.post("/leads", { first_name: "For mate", owner_member_id: mate.memberId });
    expect(denied.statusCode).toBe(403);
    expect(body(denied).error.message).toMatch(/not allowed to assign/);
    expect(
      (await y.client.post("/leads", { first_name: "For mate", owner_member_id: mate.memberId })).statusCode,
    ).toBe(201);
    expect(
      (await y.client.post("/leads", { first_name: "For outsider", owner_member_id: outsider.memberId }))
        .statusCode,
    ).toBe(403);
  });

  it("ACC-SCOPE-003 module access is enforced on direct API calls, including dashboard and report downloads", async () => {
    const o = await newOrg();
    const role = body(
      await o.client.post("/roles", { name: "Reports only", grants: [{ permission: "report:read" }] }),
    ).data;
    const m = await addMember(env.app, { ...o, roles: { ...o.roles, r: role.id } }, "r", "Report Reader");
    expect((await m.client.get("/reports")).statusCode).toBe(200);
    // Every member can read the workspace basics the app needs, but not the settings pages.
    expect(body(await m.client.get("/organization")).data.id).toBe(o.orgId);
    expect((await m.client.get("/tax-registrations")).statusCode).toBe(403);
    expect((await m.client.get("/dashboard")).statusCode).toBe(403);
    expect((await m.client.get("/reports/lead_sources?format=csv")).statusCode).toBe(403);
    for (const [method, url] of [
      ["GET", "/leads"],
      ["GET", "/invoices"],
      ["POST", "/roles"],
      ["GET", "/members/directory"],
      ["POST", "/invitations/bulk"],
      ["PATCH", `/organization`],
    ] as const) {
      const res = await m.client.request(
        method,
        url,
        method === "GET"
          ? undefined
          : method === "POST" && url === "/roles"
            ? { name: "X", grants: [] }
            : method === "POST"
              ? { invitations: [{ email: "a@b.co", role_id: o.roles.viewer }] }
              : { display_name: "Hacked" },
      );
      expect(res.statusCode, `${method} ${url}`).toBe(403);
    }
    await o.client.patch(`/roles/${role.id}`, {
      grants: [
        { permission: "report:export" },
        { permission: "dashboard:read" },
        { permission: "lead:read", scope: "all" },
      ],
    });
    expect((await m.client.get("/dashboard")).statusCode).toBe(200);
    expect((await m.client.get("/reports/lead_sources?format=csv")).statusCode).toBe(200);
  });
});

describe("bulk invitations (ACC-INV)", () => {
  it("ACC-INV-001 preview flags invalid, duplicate, existing, already-invited and shared addresses", async () => {
    const o = await newOrg();
    const existing = await addMember(env.app, o, "viewer", "Existing Person");
    const invited = uniqueEmail("invited");
    await o.client.post("/invitations", { email: invited, role_id: o.roles.viewer });
    const fresh = uniqueEmail("fresh");
    const res = await o.client.post("/invitations/preview", {
      text: `${fresh}, Asha <${fresh.toUpperCase()}>\nnot-an-email ${existing.email}; ${invited} sales-team@acme-co.in`,
      default_role_id: o.roles.sales_rep,
    });
    expect(res.statusCode).toBe(200);
    const { rows, summary } = body(res).data;
    expect(rows.map((r: any) => r.status)).toEqual([
      "ready",
      "duplicate",
      "invalid",
      "already_member",
      "already_invited",
      "ready",
    ]);
    expect(rows[5].warnings).toEqual(["shared_mailbox"]);
    expect(rows[0]).toMatchObject({ role_id: o.roles.sales_rep, role_name: "Sales Representative" });
    expect(summary).toMatchObject({
      total: 6,
      ready: 2,
      invalid: 1,
      duplicate: 1,
      existing: 1,
      already_invited: 1,
    });
    // Nothing was written: the only emails are the two invitations sent above.
    expect((await invitationEmails(o.orgId)).length).toBe(2);

    const csv = await o.client.post("/invitations/preview", {
      csv: `Name,Email,Role\nAsha Iyer,${uniqueEmail("a")},Billing Manager\nRavi,${uniqueEmail("r")},Nonexistent\n`,
    });
    const csvRows = body(csv).data.rows;
    expect(csvRows[0]).toMatchObject({
      row: 2,
      name: "Asha Iyer",
      role_id: o.roles.billing_manager,
      role_issue: null,
    });
    expect(csvRows[1].role_issue).toBe('No active role is called "Nonexistent"');
  });

  it("ACC-INV-002 invites many people at once with different roles; each gets their own email and link", async () => {
    const o = await newOrg();
    const people = [
      { email: uniqueEmail("Asha"), name: "Asha Iyer", role_id: o.roles.sales_manager },
      { email: uniqueEmail("Ravi"), name: "Ravi Kumar", role_id: o.roles.sales_rep },
      { email: uniqueEmail("Meera"), name: "Meera Shah", role_id: o.roles.billing_executive },
    ];
    const res = await o.client.post("/invitations/bulk", {
      invitations: [...people, { ...people[1]! }],
      personal_message: "Welcome to the team <3",
    });
    expect(res.statusCode).toBe(201);
    const result = body(res).data;
    expect(result).toMatchObject({ sent: 3, skipped: 1 });
    expect(result.results[3]).toMatchObject({ status: "skipped", reason: "duplicate" });
    expect(result.results.every((r: any) => r.token === undefined)).toBe(true);

    const emails = await invitationEmails(o.orgId);
    expect(emails.map((e) => e.to_addresses)).toEqual(people.map((p) => [p.email]));
    const tokens = emails.map((e) => tokenFrom(e.body_text));
    expect(new Set(tokens).size).toBe(3);
    expect(emails[0]!.subject).toMatch(/invited you to join acc-/);
    expect(emails[0]!.body_text).toContain("as Sales Manager");
    expect(emails[0]!.body_html).toContain("Welcome to the team &lt;3");
    expect(emails[0]!.reply_to).toBe(o.email);

    // Each accepts with their own password and gets their own role.
    for (const [i, p] of people.entries()) {
      const c = new Client(env.app);
      const insp = body(await c.post("/invitations/inspect", { token: tokens[i] })).data;
      expect(insp).toMatchObject({ status: "pending", email: p.email, name: p.name, account_exists: false });
      expect(
        (await c.post("/invitations/accept", { token: tokens[i], name: p.name, password: PASSWORD }))
          .statusCode,
      ).toBe(200);
    }
    const dir = body(await o.client.get("/members/directory?limit=10")).data;
    expect(dir.total).toBe(4);
    const roleOf = (email: string) => dir.items.find((m: any) => m.email === email).roles[0].id;
    expect(people.map((p) => roleOf(p.email))).toEqual(people.map((p) => p.role_id));
    const list = body(await o.client.get("/invitations?status=accepted")).data;
    expect(list).toHaveLength(3);
    expect(list.every((i: any) => i.status === "accepted" && i.accepted_by_name)).toBe(true);
  });

  it("ACC-INV-003 accept creates credentials once; later sign-ins need no registration; links are single-use", async () => {
    const o = await newOrg();
    const email = uniqueEmail("once");
    await o.client.post("/invitations/bulk", { invitations: [{ email, role_id: o.roles.sales_rep }] });
    const token = tokenFrom((await invitationEmails(o.orgId)).at(-1)!.body_text);
    const c = new Client(env.app);
    expect(
      (await c.post("/invitations/accept", { token, name: "Once Only", password: "short" })).statusCode,
    ).toBe(422);
    expect(
      (await c.post("/invitations/accept", { token, name: "Once Only", password: PASSWORD })).statusCode,
    ).toBe(200);
    // The session is live and in the inviting organization.
    expect(body(await c.get("/me")).data.active_organization_id).toBe(o.orgId);
    // Single use.
    const again = await new Client(env.app).post("/invitations/accept", {
      token,
      name: "Thief",
      password: PASSWORD,
    });
    expect(again.statusCode).toBe(404);
    expect(body(await new Client(env.app).post("/invitations/inspect", { token })).data.status).toBe(
      "accepted",
    );
    // Sign out and back in with the same credentials, no new registration.
    await c.post("/auth/logout");
    const login = await new Client(env.app).post("/auth/login", { email, password: PASSWORD });
    expect(login.statusCode).toBe(200);
    expect(body(login).data.active_organization_id).toBe(o.orgId);
    await withTenant(env.db, o.orgId, async (tx) => {
      const u = (
        await tx.query("SELECT email_verified_at, last_login_at FROM users WHERE email = $1", [email])
      ).rows[0];
      expect(u.email_verified_at).not.toBeNull();
      expect(u.last_login_at).not.toBeNull();
    });
    // Password reset works for invited users too.
    expect((await new Client(env.app).post("/auth/password-reset/request", { email })).statusCode).toBe(202);
  });

  it("ACC-INV-004 an existing VEYRA user joins a second organization with a different role and one identity", async () => {
    const a = await newOrg();
    const b = await newOrg();
    const person = await addMember(env.app, a, "sales_rep", "Two Orgs");
    await b.client.post("/invitations/bulk", {
      invitations: [{ email: person.email, role_id: b.roles.billing_manager }],
    });
    const token = tokenFrom((await invitationEmails(b.orgId)).at(-1)!.body_text);
    expect(body(await new Client(env.app).post("/invitations/inspect", { token })).data.account_exists).toBe(
      true,
    );
    // Without signing in, a second account for the same email cannot be made.
    expect(
      (await new Client(env.app).post("/invitations/accept", { token, name: "Dup", password: PASSWORD }))
        .statusCode,
    ).toBe(409);
    expect((await person.client.post("/invitations/accept", { token })).statusCode).toBe(200);
    const me = body(await person.client.get("/me")).data;
    expect(me.organizations.map((x: any) => x.id).sort()).toEqual([a.orgId, b.orgId].sort());
    expect(body(await person.client.get("/me/permissions")).data["invoice:issue"]).toBe("all");
    await person.client.post("/session/organization", { organization_id: a.orgId });
    expect(body(await person.client.get("/me/permissions")).data["invoice:issue"]).toBeUndefined();
  });

  it("ACC-INV-005 expiry, resend (new link, old one dead), revocation and re-inviting after expiry", async () => {
    const o = await newOrg();
    const email = uniqueEmail("cycle");
    const inv = body(await o.client.post("/invitations", { email, role_id: o.roles.viewer })).data;
    const first = tokenFrom((await invitationEmails(o.orgId)).at(-1)!.body_text);
    // A double click within a minute does not email twice.
    expect((await o.client.post(`/invitations/${inv.id}/resend`)).statusCode).toBe(409);
    env.clock.advance(2 * HOUR);
    const resent = await o.client.post(`/invitations/${inv.id}/resend`);
    expect(resent.statusCode).toBe(200);
    const mails = await invitationEmails(o.orgId);
    expect(mails.at(-1)!.subject).toMatch(/^Reminder: join/);
    const second = tokenFrom(mails.at(-1)!.body_text);
    expect(second).not.toBe(first);
    expect((await new Client(env.app).post("/invitations/inspect", { token: first })).statusCode).toBe(404);

    // Expiry. (The owner's 12-hour session has ended too: sign in again.)
    env.clock.advance(73 * HOUR);
    o.client = new Client(env.app);
    await o.client.post("/auth/login", { email: o.email, password: PASSWORD });
    expect(body(await o.client.get("/invitations")).data[0]).toMatchObject({
      id: inv.id,
      status: "expired",
      send_count: 2,
    });
    expect(body(await o.client.get("/invitations?status=expired")).data.map((i: any) => i.id)).toEqual([
      inv.id,
    ]);
    const late = await new Client(env.app).post("/invitations/accept", {
      token: second,
      name: "Late",
      password: PASSWORD,
    });
    expect(late.statusCode).toBe(404);
    // Inviting the same person again re-issues the expired invitation.
    const re = body(
      await o.client.post("/invitations/bulk", { invitations: [{ email, role_id: o.roles.sales_rep }] }),
    ).data;
    expect(re.results[0]).toMatchObject({ status: "resent", invitation_id: inv.id });
    // An open (not expired) one is skipped unless resend_existing.
    const skip = body(
      await o.client.post("/invitations/bulk", { invitations: [{ email, role_id: o.roles.sales_rep }] }),
    ).data;
    expect(skip.results[0]).toMatchObject({ status: "skipped", reason: "already_invited" });

    // Revocation kills the link.
    const third = tokenFrom((await invitationEmails(o.orgId)).at(-1)!.body_text);
    expect((await o.client.delete(`/invitations/${inv.id}`)).statusCode).toBe(204);
    expect(body(await new Client(env.app).post("/invitations/inspect", { token: third })).data.status).toBe(
      "revoked",
    );
    expect(
      (await new Client(env.app).post("/invitations/accept", { token: third, name: "R", password: PASSWORD }))
        .statusCode,
    ).toBe(404);
    expect((await o.client.delete(`/invitations/${inv.id}`)).statusCode).toBe(404);
    expect(body(await o.client.get("/invitations?status=revoked")).data[0].status).toBe("revoked");
  });

  it("ACC-INV-006 existing members are never invited twice; one person, one membership", async () => {
    const o = await newOrg();
    const m = await addMember(env.app, o, "viewer", "Already Here");
    const single = await o.client.post("/invitations", { email: m.email, role_id: o.roles.viewer });
    expect(single.statusCode).toBe(409);
    const bulk = body(
      await o.client.post("/invitations/bulk", {
        invitations: [{ email: m.email.toUpperCase(), role_id: o.roles.viewer }],
      }),
    ).data;
    expect(bulk.results[0]).toMatchObject({ status: "skipped", reason: "already_member" });
    expect(
      body(
        await o.client.post("/invitations/bulk", {
          invitations: [{ email: "nope", role_id: o.roles.viewer }],
        }),
      ).error.code,
    ).toBe("validation_failed");
  });
});

describe("users and access management (ACC-USR)", () => {
  it("ACC-USR-001 directory search, filters, paging and last sign-in", async () => {
    const o = await newOrg();
    for (const name of ["Zara Rep", "Yusuf Rep", "Xavier Billing"])
      await addMember(env.app, o, name.includes("Billing") ? "billing_executive" : "sales_rep", name);
    const page1 = body(await o.client.get("/members/directory?limit=2&page=1")).data;
    expect(page1.total).toBe(4);
    expect(page1.items).toHaveLength(2);
    expect(page1.counts).toEqual({ active: 4, disabled: 0 });
    expect(body(await o.client.get("/members/directory?search=rep")).data.total).toBe(2);
    expect(
      body(await o.client.get(`/members/directory?role_id=${o.roles.billing_executive}`)).data.items[0].name,
    ).toBe("Xavier Billing");
    expect(body(await o.client.get("/members/directory?search=%25")).data.total).toBe(0);
    const owner = body(await o.client.get("/members/directory?search=Owner")).data.items[0];
    expect(owner.last_login_at).not.toBeNull(); // signing up counts as the first sign-in
  });

  it("ACC-USR-002 deactivation cuts access on the next request; reactivation restores it", async () => {
    const o = await newOrg();
    const m = await addMember(env.app, o, "sales_rep", "Temp Worker");
    expect((await m.client.get("/leads")).statusCode).toBe(200);
    const off = await o.client.patch(`/members/${m.memberId}`, { status: "disabled" });
    expect(body(off).data.status).toBe("disabled");
    expect((await m.client.get("/leads")).statusCode).toBe(403);
    // Signing in again does not bring them back into this organization.
    const relogin = await new Client(env.app).post("/auth/login", { email: m.email, password: PASSWORD });
    expect(body(relogin).data.active_organization_id).toBeNull();
    expect(body(await o.client.get("/members/directory?status=disabled")).data.total).toBe(1);
    await o.client.patch(`/members/${m.memberId}`, { status: "active" });
    expect((await m.client.post("/session/organization", { organization_id: o.orgId })).statusCode).toBe(200);
    expect((await m.client.get("/leads")).statusCode).toBe(200);
    const audit = body(await o.client.get(`/audit-logs?entity_id=${m.memberId}`)).data.map(
      (a: any) => a.action,
    );
    expect(audit).toEqual(
      expect.arrayContaining(["member.deactivated", "member.reactivated", "member.joined"]),
    );
  });

  it("ACC-USR-003 the last owner is protected and nobody changes their own access", async () => {
    const o = await newOrg();
    const me = body(await o.client.get("/members")).data[0];
    expect((await o.client.patch(`/members/${me.id}`, { role_ids: [o.roles.admin] })).statusCode).toBe(409);
    expect((await o.client.patch(`/members/${me.id}`, { status: "disabled" })).statusCode).toBe(422);
    const admin = await addMember(env.app, o, "admin", "Second Admin");
    expect((await admin.client.patch(`/members/${me.id}`, { status: "disabled" })).statusCode).toBe(403);
    expect(
      (await admin.client.patch(`/members/${admin.memberId}`, { role_ids: [o.roles.owner] })).statusCode,
    ).toBe(403);
    expect(
      (await admin.client.patch(`/members/${admin.memberId}`, { role_ids: [o.roles.viewer] })).statusCode,
    ).toBe(403);
  });
});

describe("escalation guard and tenant isolation (ACC-SEC)", () => {
  it("ACC-SEC-001 a delegated user manager can only give access they hold themselves", async () => {
    const o = await newOrg();
    const hr = body(
      await o.client.post("/roles", {
        name: "People manager",
        grants: [
          { permission: "member:invite" },
          { permission: "member:manage" },
          { permission: "role:manage" },
          { permission: "lead:read", scope: "team" },
        ],
      }),
    ).data;
    const pm = await addMember(env.app, { ...o, roles: { ...o.roles, pm: hr.id } }, "pm", "People Manager");
    // Cannot create a role with more than they have.
    const wider = await pm.client.post("/roles", {
      name: "Wider",
      grants: [{ permission: "lead:read", scope: "all" }],
    });
    expect(wider.statusCode).toBe(403);
    expect(body(wider).error.message).toMatch(/Leads: View leads/);
    expect(
      (await pm.client.post("/roles", { name: "Void", grants: [{ permission: "invoice:void" }] })).statusCode,
    ).toBe(403);
    const ok = await pm.client.post("/roles", {
      name: "Narrow",
      grants: [{ permission: "lead:read", scope: "own" }],
    });
    expect(ok.statusCode).toBe(201);
    // Cannot invite someone as Administrator, or as a role wider than their own.
    const asAdmin = await pm.client.post("/invitations/bulk", {
      invitations: [{ email: uniqueEmail("e"), role_id: o.roles.admin }],
    });
    expect(asAdmin.statusCode).toBe(403);
    expect(
      (await pm.client.post("/invitations", { email: uniqueEmail("f"), role_id: body(ok).data.id }))
        .statusCode,
    ).toBe(201);
    // Cannot edit, duplicate or change people holding wider access.
    expect(
      (await pm.client.patch(`/roles/${o.roles.billing_manager}`, { name: "Mine now" })).statusCode,
    ).toBe(403);
    expect((await pm.client.post(`/roles/${o.roles.admin}/duplicate`, {})).statusCode).toBe(403);
    const fin = await addMember(env.app, o, "billing_manager", "Finance Person");
    expect((await pm.client.patch(`/members/${fin.memberId}`, { status: "disabled" })).statusCode).toBe(403);
  });

  it("ACC-SEC-002 one organization can never see or change another's roles, users or invitations", async () => {
    const a = await newOrg();
    const b = await newOrg();
    const role = body(await a.client.post("/roles", { name: "A secret", grants: [] })).data;
    const inv = body(
      await a.client.post("/invitations", { email: uniqueEmail("a"), role_id: a.roles.viewer }),
    ).data;
    const member = await addMember(env.app, a, "sales_rep", "A Member");
    expect((await b.client.get(`/roles/${role.id}`)).statusCode).toBe(404);
    expect((await b.client.patch(`/roles/${role.id}`, { name: "Owned" })).statusCode).toBe(404);
    expect((await b.client.post(`/roles/${role.id}/duplicate`, {})).statusCode).toBe(404);
    expect((await b.client.post(`/roles/${role.id}/deactivate`)).statusCode).toBe(404);
    expect((await b.client.delete(`/roles/${role.id}`)).statusCode).toBe(404);
    expect((await b.client.post(`/invitations/${inv.id}/resend`)).statusCode).toBe(404);
    expect((await b.client.delete(`/invitations/${inv.id}`)).statusCode).toBe(404);
    expect((await b.client.patch(`/members/${member.memberId}`, { status: "disabled" })).statusCode).toBe(
      404,
    );
    // Using another organization's role id in your own invitation or member change fails.
    expect(
      (await b.client.post("/invitations", { email: uniqueEmail("b"), role_id: role.id })).statusCode,
    ).toBe(422);
    expect(body(await b.client.get("/roles")).data.map((r: any) => r.id)).not.toContain(role.id);
    expect(body(await b.client.get("/members/directory")).data.total).toBe(1);
    expect(body(await b.client.get("/invitations?status=all")).data).toEqual([]);
    // A member of A cannot switch their session into B.
    expect((await member.client.post("/session/organization", { organization_id: b.orgId })).statusCode).toBe(
      404,
    );
  });

  it("ACC-SEC-003 every access change is in the audit log", async () => {
    const o = await newOrg();
    const role = body(
      await o.client.post("/roles", { name: "Audited", grants: [{ permission: "lead:read", scope: "own" }] }),
    ).data;
    await o.client.patch(`/roles/${role.id}`, { grants: [{ permission: "lead:read", scope: "all" }] });
    await o.client.post(`/roles/${role.id}/duplicate`, {});
    await o.client.post(`/roles/${role.id}/deactivate`);
    await o.client.post("/invitations/bulk", {
      invitations: [
        { email: uniqueEmail("p"), role_id: o.roles.viewer },
        { email: uniqueEmail("q"), role_id: o.roles.viewer },
      ],
    });
    const actions = body(await o.client.get("/audit-logs?limit=50")).data.map((a: any) => a.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        "role.created",
        "role.updated",
        "role.duplicated",
        "role.deactivated",
        "invitation.created",
        "invitation.batch_sent",
      ]),
    );
    const upd = body(await o.client.get(`/audit-logs?entity_id=${role.id}`)).data.find(
      (a: any) => a.action === "role.updated",
    );
    expect(upd.changes.permissions.scope_changed).toEqual([
      { permission: "lead:read", from: "own", to: "all" },
    ]);
  });

  it("ACC-SEC-004 invitation links are not returned when emails are really delivered", async () => {
    const prod = await createTestEnv("veyra_sales_test_access_smtp", {
      EMAIL_TRANSPORT: "smtp",
      SMTP_URL: "smtp://127.0.0.1:2599",
    });
    try {
      const o = await ownerWithOrg(prod.app, "acc-smtp");
      const res = body(
        await o.client.post("/invitations", { email: uniqueEmail("s"), role_id: o.roles.viewer }),
      ).data;
      expect(res.accept_url).toBeUndefined();
      const bulk = body(
        await o.client.post("/invitations/bulk", {
          invitations: [{ email: uniqueEmail("t"), role_id: o.roles.viewer }],
        }),
      ).data;
      expect(bulk.results[0].accept_url).toBeUndefined();
    } finally {
      await prod.close();
    }
  });
});
