/**
 * Writes docs/api/openapi.json from the route definitions. Run after changing a route:
 *   pnpm --filter @veyra-sales/api openapi
 * No database is needed: the pool is created but never connected.
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config/env.js";
import { createPool } from "../src/shared/db.js";
import { renderOpenApi } from "../src/openapi/render.js";

const config = loadConfig({
  NODE_ENV: "test",
  DATABASE_URL: "postgres://unused@localhost:1/veyra_sales_openapi",
  SESSION_SECRET: "openapi-export-only-openapi-export-only-0123456789",
  LOG_LEVEL: "silent",
});
const db = createPool(config.DATABASE_URL, 1);
const app = await buildApp({ config, db });
const out = fileURLToPath(new URL("../../../docs/api/openapi.json", import.meta.url));
writeFileSync(out, await renderOpenApi(app));
await app.close();
await db.end();
console.log(`Wrote ${out}`);
