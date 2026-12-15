/** Public API of the catalogue module (products and services, tax categories and rates, price lists). */
export { ProductService, loadProduct, decimal4, redactCost, UNITS } from "./application/product-service.js";
export { PriceListService, priceFor } from "./application/price-list-service.js";
export {
  TaxService,
  seedSalesDefaults,
  resolveTaxCategory,
  orgToday,
  DEFAULT_TAX_CATEGORIES,
  GST_RATES_EFFECTIVE_FROM,
  type ResolvedTax,
  type TaxKind,
} from "./application/tax-service.js";
export { catalogueRoutes } from "./presentation/routes.js";
