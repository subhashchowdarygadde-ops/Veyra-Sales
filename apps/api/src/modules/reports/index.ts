/** Public API of the reports module (Phase 6a, spec Module N). */
export {
  ReportService,
  REPORTS,
  reportCsv,
  type ReportKey,
  type ReportResult,
} from "./application/report-service.js";
export {
  DashboardService,
  STALE_DEAL_DAYS,
  DUE_SOON_DAYS,
  RECENT_WIN_DAYS,
} from "./application/dashboard-service.js";
export { reportRoutes } from "./presentation/routes.js";
