/** Public API of the CRM module (companies, contacts, leads, pipelines, deals, activities, tags). */
export { CompanyService } from "./application/company-service.js";
export { ContactService } from "./application/contact-service.js";
export { LeadService } from "./application/lead-service.js";
export { PipelineService, seedDefaultPipeline, DEFAULT_PIPELINE } from "./application/pipeline-service.js";
export { DealService } from "./application/deal-service.js";
export { ActivityService } from "./application/activity-service.js";
export { ExportService } from "./application/export-service.js";
export { TagService } from "./application/tag-service.js";
export { csvCell, parseCsv, toCsv } from "./application/csv.js";
export { crmRoutes } from "./presentation/routes.js";

// Record-scope, pagination and loading helpers shared with the sales module (quotations, orders).
export {
  assertAssignableOwner,
  assertReadable,
  assertWritable,
  canSee,
  cursorFilter,
  decodeCursor,
  likePattern,
  ownerFilter,
  ownersFor,
  phoneOrThrow,
  toPage,
  type Owners,
  type Page,
} from "./application/common.js";
export { loadCompany, COMPANY_COLUMNS } from "./application/company-service.js";
export { loadDeal, normalizeMoney } from "./application/deal-service.js";
