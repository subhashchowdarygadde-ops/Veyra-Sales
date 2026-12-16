/**
 * Backup and restore drill from the command line:
 *   DATABASE_OWNER_URL=postgres://backup_role:...@host:5432/veyra_sales \
 *   DRILL_TARGET_DB=veyra_sales_restore_drill DB_APP_PASSWORD=... pnpm --filter @veyra-sales/database backup:drill
 * Exits with 1 if the restored copy differs from the source in any way the drill checks.
 */
import { runDrill } from "./backup-drill.js";

const sourceUrl = process.env.DATABASE_OWNER_URL;
if (!sourceUrl) {
  console.error("DATABASE_OWNER_URL is required");
  process.exit(1);
}
const report = await runDrill({
  sourceUrl,
  targetDb: process.env.DRILL_TARGET_DB ?? "veyra_sales_restore_drill",
  appPassword: process.env.DB_APP_PASSWORD,
});
process.exit(report.ok ? 0 : 1);
