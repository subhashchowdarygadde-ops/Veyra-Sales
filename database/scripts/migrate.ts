import { migrateDown, migrateUp, resetDatabase } from "./migrator.js";

const ownerUrl = process.env.DATABASE_OWNER_URL;
if (!ownerUrl) {
  console.error("DATABASE_OWNER_URL is required");
  process.exit(1);
}
const command = process.argv[2] ?? "up";
const appPassword = process.env.DB_APP_PASSWORD;

if (command === "up") await migrateUp({ ownerUrl, appPassword });
else if (command === "down") await migrateDown({ ownerUrl });
else if (command === "reset") {
  await resetDatabase(ownerUrl);
  await migrateUp({ ownerUrl, appPassword });
} else {
  console.error(`Unknown command ${command}. Use up | down | reset.`);
  process.exit(1);
}
