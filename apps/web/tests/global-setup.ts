import { migrateUp, resetDatabase } from "../../../database/scripts/migrator.ts";

export default async function globalSetup() {
  const owner = process.env.E2E_DATABASE_OWNER_URL ?? "postgres://postgres@localhost:5432/veyra_sales_e2e";
  await resetDatabase(owner);
  await migrateUp({ ownerUrl: owner, appPassword: "e2e-app-password", log: () => {} });
}
