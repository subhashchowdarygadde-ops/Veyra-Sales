/** Public API of the sales module (deal products, quotations, sales orders, sales settings and reports). */
export { DealItemService } from "./application/deal-item-service.js";
export { QuotationService, loadQuotation, loadVersion } from "./application/quotation-service.js";
export { SalesOrderService } from "./application/sales-order-service.js";
export { SalesSettingsService } from "./application/settings-service.js";
export { SalesReportService } from "./application/report-service.js";
export {
  renderQuotationPdf,
  type PdfQuotation,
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
  type LineDraft,
  type ResolvedLine,
  mergeTaxHeader,
  taxHeaderColumns,
  TAX_HEADER_INSERT,
  taxHeaderValues,
  TREATMENTS,
  type TaxHeaderInput,
  type TaxTreatment,
} from "./application/document-builder.js";
export {
  addDays,
  docEvents,
  loadSettings,
  nextDocumentNumber,
  numberMaxLength,
  type Numbering,
  recordDocEvent,
} from "./application/sales-common.js";
export { salesRoutes } from "./presentation/routes.js";
export { CurrencyCode, ItemCode, NumberPattern, TaxHeaderFields } from "./presentation/schemas.js";
export { assertNumberPattern } from "./application/settings-service.js";
