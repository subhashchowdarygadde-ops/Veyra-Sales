import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testUrls } from "../../../database/tests/helpers.js";
import { loadConfig } from "../src/config/env.js";
import { withTenant } from "../src/shared/db.js";
import { Client, PASSWORD, createTestEnv, ownerWithOrg, uniqueEmail, type TestEnv } from "./helpers.js";

const DB = "veyra_sales_security";
const MINUTE = 60_000;

describe("Phase 7b security hardening", () => {
  let env: TestEnv;
  let owner: pg.Client;

  beforeAll(async () => {
    env = await createTestEnv(DB, {
      SESSION_TTL_HOURS: "720",
      SESSION_IDLE_MINUTES: "60",
      LOGIN_LOCKOUT_THRESHOLD: "5",
      LOGIN_LOCKOUT_MINUTES: "15",
      WEB_PUBLIC_URL: "https://app.example.test",
    });
    owner = new pg.Client({ connectionString: testUrls(DB).owner });
    await owner.connect();
  });
  afterAll(async () => {
    await owner.end();
    await env.close();
  });

  /** System emails (organization_id NULL) to an address, newest first, read as the database owner. */
  const systemMail = async (to: string) =>
    (
      await owner.query<{ subject: string; body_text: string; related_type: string }>(
        `SELECT subject, body_text, related_type FROM email_messages
          WHERE organization_id IS NULL AND $1 = ANY(to_addresses) ORDER BY created_at DESC, id DESC`,
        [to],
      )
    ).rows;

  const signUp = async (prefix: string) => {
    const email = uniqueEmail(prefix);
    const c = new Client(env.app);
    expect(
      (await c.post("/auth/signup", { email, name: `User ${prefix}`, password: PASSWORD })).statusCode,
    ).toBe(201);
    return { email, client: c };
  };
  const login = (email: string, password: string) =>
    new Client(env.app).post("/auth/login", { email, password });

  it("SEC-001 an account refuses sign-in after repeated wrong passwords, tells its owner, and opens again later", async () => {
    const { email } = await signUp("lock");
    // Four wrong passwords, then the right one: the counter starts again.
    for (let i = 0; i < 4; i++) expect((await login(email, "wrong-password-123")).statusCode).toBe(401);
    expect((await login(email, PASSWORD)).statusCode).toBe(200);
    // Five wrong in a row lock it. The right password is then refused with the same answer as a wrong one.
    for (let i = 0; i < 5; i++) expect((await login(email, "wrong-password-123")).statusCode).toBe(401);
    const locked = await login(email, PASSWORD);
    expect(locked.statusCode).toBe(401);
    expect(locked.json()).toMatchObject({
      error: { code: "unauthenticated", message: "Email or password is incorrect" },
    });
    const unknown = await login(uniqueEmail("nobody"), PASSWORD);
    expect(unknown.json().error.message).toBe(locked.json().error.message);
    // The owner of the account is told by email, once.
    const mails = await systemMail(email);
    expect(mails.map((m) => m.subject)).toEqual(["Sign-in to your VEYRA Sales account was paused"]);
    expect(mails[0]!.body_text).toContain("https://app.example.test/forgot-password");
    // 15 minutes later the right password works again.
    env.clock.advance(16 * MINUTE);
    expect((await login(email, PASSWORD)).statusCode).toBe(200);
  });

  it("SEC-002 a staff session ends after 60 minutes without a request, and stays ended", async () => {
    const { client } = await signUp("idle");
    const start = env.clock.now().getTime();
    env.clock.set(new Date(start + 50 * MINUTE));
    expect((await client.get("/me")).statusCode).toBe(200); // activity keeps it alive
    env.clock.set(new Date(start + 105 * MINUTE));
    expect((await client.get("/me")).statusCode).toBe(200); // 55 minutes after the last request
    env.clock.set(new Date(start + 166 * MINUTE));
    expect((await client.get("/me")).statusCode).toBe(401); // 61 minutes idle
    env.clock.set(new Date(start + 167 * MINUTE));
    expect((await client.get("/me")).statusCode).toBe(401); // revoked, not revived
  });

  it("SEC-003 changing a password needs the current one and signs out every other session", async () => {
    const { email, client } = await signUp("change");
    const other = new Client(env.app);
    expect((await other.post("/auth/login", { email, password: PASSWORD })).statusCode).toBe(200);
    const wrong = await client.post("/auth/password", {
      current_password: "not-my-password",
      new_password: "a-brand-new-passphrase",
    });
    expect(wrong.statusCode).toBe(422);
    expect(wrong.json().error.details[0].field).toBe("current_password");
    const same = await client.post("/auth/password", { current_password: PASSWORD, new_password: PASSWORD });
    expect(same.json().error.details[0].field).toBe("new_password");
    const short = await client.post("/auth/password", { current_password: PASSWORD, new_password: "short" });
    expect(short.statusCode).toBe(422);

    const changed = await client.post("/auth/password", {
      current_password: PASSWORD,
      new_password: "a-brand-new-passphrase",
    });
    expect(changed.statusCode).toBe(200);
    expect(changed.json().data).toEqual({ changed: true, other_sessions_ended: 1 });
    expect((await client.get("/me")).statusCode).toBe(200);
    expect((await other.get("/me")).statusCode).toBe(401);
    expect((await login(email, PASSWORD)).statusCode).toBe(401);
    expect((await login(email, "a-brand-new-passphrase")).statusCode).toBe(200);
    // Without a session the endpoint is refused.
    expect(
      (
        await new Client(env.app).post("/auth/password", {
          current_password: "x",
          new_password: "y".repeat(12),
        })
      ).statusCode,
    ).toBe(401);
  });

  it("SEC-004 a password reset link is emailed only to a real account, works once, expires, and ends every session", async () => {
    const { email, client } = await signUp("reset");
    // Unknown addresses get the same answer and nothing is sent.
    const nobody = uniqueEmail("ghost");
    const unknown = await new Client(env.app).post("/auth/password-reset/request", { email: nobody });
    expect(unknown.statusCode).toBe(202);
    expect(await systemMail(nobody)).toEqual([]);

    const asked = await new Client(env.app).post("/auth/password-reset/request", {
      email: email.toUpperCase(),
    });
    expect(asked.statusCode).toBe(202);
    expect(asked.json().data).toEqual(unknown.json().data);
    const [mail] = await systemMail(email);
    expect(mail!.subject).toBe("Reset your VEYRA Sales password");
    const token = /https:\/\/app\.example\.test\/reset-password#token=([A-Za-z0-9_-]+)/.exec(
      mail!.body_text,
    )?.[1];
    expect(token).toBeTruthy();
    // Only the token's hash is stored.
    const stored = await owner.query<{ token_hash: Buffer }>(
      "SELECT r.token_hash FROM password_resets r JOIN users u ON u.id = r.user_id WHERE u.email = $1",
      [email],
    );
    expect(stored.rows[0]!.token_hash.toString("utf8")).not.toContain(token!);

    const done = await new Client(env.app).post("/auth/password-reset", {
      token,
      new_password: "reset-to-this-passphrase",
    });
    expect(done.statusCode).toBe(200);
    expect((await client.get("/me")).statusCode).toBe(401); // every session ended
    expect((await login(email, PASSWORD)).statusCode).toBe(401);
    expect((await login(email, "reset-to-this-passphrase")).statusCode).toBe(200);
    // The link works once.
    const again = await new Client(env.app).post("/auth/password-reset", {
      token,
      new_password: "another-passphrase-here",
    });
    expect(again.statusCode).toBe(422);
    expect(again.json().error.details[0].field).toBe("token");

    // An expired link is refused.
    expect((await new Client(env.app).post("/auth/password-reset/request", { email })).statusCode).toBe(202);
    const late = /#token=([A-Za-z0-9_-]+)/.exec((await systemMail(email))[0]!.body_text)![1];
    env.clock.advance(31 * MINUTE);
    const expired = await new Client(env.app).post("/auth/password-reset", {
      token: late,
      new_password: "too-late-passphrase",
    });
    expect(expired.statusCode).toBe(422);

    // At most 3 links per account in 15 minutes (the earlier ones are now 31 minutes old); further
    // asks get the same answer and send nothing.
    const before = (await systemMail(email)).length;
    for (let i = 0; i < 4; i++)
      expect((await new Client(env.app).post("/auth/password-reset/request", { email })).statusCode).toBe(
        202,
      );
    expect((await systemMail(email)).length).toBe(before + 3);
  });

  it("SEC-005 system emails are invisible to every organization, and only the database function can create them", async () => {
    const o = await ownerWithOrg(env.app, "sec-org");
    expect(
      (await new Client(env.app).post("/auth/password-reset/request", { email: o.email })).statusCode,
    ).toBe(202);
    expect((await systemMail(o.email)).length).toBe(1);
    await withTenant(env.db, o.orgId, async (tx) => {
      const { rows } = await tx.query("SELECT id FROM email_messages WHERE organization_id IS NULL");
      expect(rows).toEqual([]);
      await expect(
        tx.query(
          "INSERT INTO email_messages (id, organization_id, to_addresses, subject, body_text) VALUES (gen_random_uuid(), NULL, ARRAY['x@y.z'], 's', 'b')",
        ),
      ).rejects.toThrow(/row-level security/);
    });
    // A used reset link cannot be reopened, even by the database owner.
    await owner.query(
      "UPDATE password_resets SET used_at = now() WHERE user_id = (SELECT id FROM users WHERE email = $1)",
      [o.email],
    );
    await expect(
      owner.query(
        "UPDATE password_resets SET used_at = NULL WHERE user_id = (SELECT id FROM users WHERE email = $1)",
        [o.email],
      ),
    ).rejects.toThrow(/already used/);
  });

  it("SEC-006 production refuses plain-http public URLs and a short session secret", () => {
    const base = {
      NODE_ENV: "production",
      DATABASE_URL: "postgres://u@localhost/veyra_sales",
      SESSION_SECRET: "k7Qp2Zr9Xw4Lm8Nt3Vb6Hy1Jd5Fs0Gc7Ae2Ru9Io4Pk8Ml3Qn6Wz1Xe5Ty0Uv7S",
      WEB_PUBLIC_URL: "https://app.veyrasales.in",
      API_PUBLIC_URL: "https://api.veyrasales.in",
    };
    expect(() => loadConfig(base)).not.toThrow();
    expect(() => loadConfig({ ...base, WEB_PUBLIC_URL: "http://app.veyrasales.in" })).toThrow(
      /WEB_PUBLIC_URL/,
    );
    expect(() => loadConfig({ ...base, API_PUBLIC_URL: "http://api.veyrasales.in" })).toThrow(
      /API_PUBLIC_URL/,
    );
    expect(() => loadConfig({ ...base, SESSION_SECRET: "a".repeat(64) })).toThrow(/SESSION_SECRET/);
    expect(() => loadConfig({ ...base, SESSION_SECRET: "x".repeat(32) + "abcdefghij" })).toThrow(
      /SESSION_SECRET/,
    );
  });
});
