import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import SwaggerParser from "@apidevtools/swagger-parser";
import { EVENT_TYPES } from "@veyra-sales/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OPERATION_SUMMARIES, accessFor, operationKey } from "../src/openapi/operations.js";
import { renderOpenApi } from "../src/openapi/render.js";
import { createTestEnv, type TestEnv } from "./helpers.js";

type Spec = {
  paths: Record<string, Record<string, { summary: string; operationId: string; security: unknown[] }>>;
};

const SAMPLE_PARAMS: Record<string, string> = {
  key: "follow_up_due",
  entity: "leads",
  version: "1",
  provider: "stripe",
  token: "t".repeat(40),
  attempt: "0193b8e2-7c1a-7d3e-9f00-1234567890ab",
};

describe("API and event contracts", () => {
  let env: TestEnv;
  let spec: Spec;
  beforeAll(async () => {
    env = await createTestEnv("veyra_sales_api_contracts");
    const res = await env.app.inject({ method: "GET", url: "/api/v1/openapi.json" });
    spec = res.json() as Spec;
  });
  afterAll(async () => env.close());

  const operations = () =>
    Object.entries(spec.paths).flatMap(([path, item]) =>
      Object.entries(item).map(([method, op]) => ({ method: method.toUpperCase(), path, op })),
    );

  it("API-OAS-001 the committed OpenAPI file is current, valid, and every operation has a summary, operationId and security", async () => {
    const committed = readFileSync(new URL("../../../docs/api/openapi.json", import.meta.url), "utf8");
    expect(committed, "run `pnpm --filter @veyra-sales/api openapi`").toBe(await renderOpenApi(env.app));

    const ops = operations();
    expect(ops.length).toBeGreaterThan(200);
    for (const { method, path, op } of ops) {
      expect(op.summary, `${method} ${path}`).not.toMatch(/^UNDOCUMENTED/);
      expect(op.security, `${method} ${path}`).toEqual(expect.any(Array));
    }
    expect(new Set(ops.map((o) => o.op.operationId)).size).toBe(ops.length);
    // No summary left behind for a route that no longer exists.
    const live = new Set(ops.map((o) => operationKey(o.method, o.path)));
    expect(Object.keys(OPERATION_SUMMARIES).filter((k) => !live.has(k))).toEqual([]);

    await expect(SwaggerParser.validate(JSON.parse(committed) as never)).resolves.toBeTruthy();
  });

  it("API-OAS-002 every staff and portal operation turns away an anonymous call with 401, before reading the body", async () => {
    const checked: string[] = [];
    for (const { method, path } of operations()) {
      const access = accessFor(method, path);
      if (access === "public") continue;
      const url = path.replace(
        /\{([^}]+)\}/g,
        (_, name: string) => SAMPLE_PARAMS[name] ?? "0193b8e2-7c1a-7d3e-9f00-1234567890ab",
      );
      const res = await env.app.inject({
        method: method as "GET",
        url,
        ...(method === "GET" || method === "DELETE" ? {} : { payload: { unexpected: "x".repeat(10) } }),
      });
      expect(res.statusCode, `${method} ${path}`).toBe(401);
      expect(res.json(), `${method} ${path}`).toMatchObject({ error: { code: "unauthenticated" } });
      checked.push(`${method} ${path}`);
    }
    expect(checked.length).toBeGreaterThan(180);
    expect(checked.filter((c) => c.includes("/portal/")).length).toBeGreaterThan(15);
  });

  it("API-CON-001 every event the code writes is in the catalogue, and every catalogued event is written somewhere", () => {
    const root = new URL("../src", import.meta.url).pathname;
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (p.endsWith(".ts")) files.push(p);
      }
    };
    walk(root);
    const written = new Set<string>();
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      for (const m of src.matchAll(
        /enqueueEvent\([\s\S]*?type: (?:"([a-z_]+\.[a-z_]+)"|`([a-z_]+)\.\$\{decision\}`)/g,
      )) {
        if (m[1]) written.add(m[1]);
        else written.add(`${m[2]}.accepted`).add(`${m[2]}.rejected`);
      }
    }
    expect([...written].filter((t) => !(EVENT_TYPES as string[]).includes(t))).toEqual([]);
    expect(EVENT_TYPES.filter((t) => !written.has(t))).toEqual([]);
    // Nothing writes to the outbox except through enqueueEvent, which checks the contract.
    const raw = files.filter(
      (f) => !f.endsWith("shared/outbox.ts") && /INSERT INTO outbox_events/.test(readFileSync(f, "utf8")),
    );
    expect(raw).toEqual([]);
  });
});
