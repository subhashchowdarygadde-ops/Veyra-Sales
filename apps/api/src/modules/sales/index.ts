/** Public API of the sales module (deal products, quotations, sales orders, sales settings and reports). */
export { DealItemService } from "./application/deal-item-service.js";
export { QuotationService, loadQuotation, loadVersion } from "./application/quotation-service.js";
export { SalesOrderService } from "./application/sales-order-service.js";
export { SalesSettingsService } from "./application/settings-service.js";
export { SalesReportService } from "./application/report-service.js";
export {
  renderQuotationPdf,
  renderDocumentPdf,
  amountInWords,
  formatIndian,
  type PdfSnapshot,
  type PdfBranding,
} from "./application/pdf.js";
export {
  buildDocument,
  insertItems,
  loadItems,
  itemsToDrafts,
  totalsColumns,
  assertFound,
  FOREIGN_COUNTRY_CODE,
  type BuiltDocument,
  type Discount,
  type DocSupplyType,
  type LineDraft,
  type ResolvedLine,
} from "./application/document-builder.js";
export {
  addDays,
  docEvents,
  loadSettings,
  nextDocumentNumber,
  recordDocEvent,
} from "./application/sales-common.js";
export { salesRoutes } from "./presentation/routes.js";
