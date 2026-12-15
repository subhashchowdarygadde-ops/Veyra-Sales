/** Public API of the sales module (deal products, quotations, sales orders, sales settings and reports). */
export { DealItemService } from "./application/deal-item-service.js";
export { QuotationService } from "./application/quotation-service.js";
export { SalesOrderService } from "./application/sales-order-service.js";
export { SalesSettingsService } from "./application/settings-service.js";
export { SalesReportService } from "./application/report-service.js";
export { renderQuotationPdf, amountInWords, formatIndian } from "./application/pdf.js";
export { salesRoutes } from "./presentation/routes.js";
