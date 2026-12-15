import { buildApp } from "./app.js";
import { loadConfig } from "./config/env.js";
import { createPool } from "./shared/db.js";

const config = loadConfig();
const db = createPool(config.DATABASE_URL, config.DB_POOL_MAX);
const app = await buildApp({ config, db });

const shutdown = async (signal: string) => {
  app.log.info({ signal }, "shutting down");
  await app.close();
  await db.end();
  process.exit(0);
};
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

await app.listen({ host: "0.0.0.0", port: config.API_PORT });
