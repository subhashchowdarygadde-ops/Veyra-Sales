import type { ConfiguredRate, TaxCategoryKind, TaxRegimeId } from "@veyra-sales/money";
import { COUNTRIES } from "./countries.js";
import { AE_REGIONS, IN_REGIONS, US_REGIONS, type Region } from "./regions.js";
import type { TaxIdType } from "./tax-ids.js";

/**
 * A country pack holds everything that differs by the seller's country. Rates are seed data that
 * organizations can edit; they are marked [Verify] in docs/finance until an adviser has reviewed them.
 * Adding a country means adding a pack here (and tests), never a schema change.
 */
export type PaymentMethod =
  "bank_transfer" | "card" | "cash" | "cheque" | "upi" | "direct_debit" | "online" | "other";

export interface SeedTaxCategory {
  name: string;
  kind: TaxCategoryKind;
  rates: ConfiguredRate[];
  description: string;
  /** Regime-specific reporting bucket, e.g. India "nil_rated" or "non_gst". */
  reportingCode?: string;
}

export interface AddressFormat {
  regionLabel: string;
  regionRequired: boolean;
  /** Fixed list when the country has one we validate against; otherwise free text. */
  regions: readonly Region[] | null;
  postalLabel: string;
  postalRequired: boolean;
  postalPattern: RegExp | null;
  postalExample: string;
}

export interface CountryPack {
  country: string;
  name: string;
  /** True for the hand-maintained packs; false for the generic pack built for any other country. */
  dedicated: boolean;
  currency: string;
  locale: string;
  timezone: string | null;
  fyStartMonth: number;
  /** Regimes a seller in this country may use; the first is the default when registered for tax. */
  taxRegimes: TaxRegimeId[];
  /** Word used for tax on screens and documents: "GST", "VAT", "Sales tax" or "Tax". */
  taxLabel: string;
  /** Tax ID type of the seller's registration under the default regime. */
  registrationIdType: TaxIdType | null;
  /** Tax ID types offered for customers based in this country. */
  customerTaxIdTypes: TaxIdType[];
  defaultTaxCategories: SeedTaxCategory[];
  /** Label for the product classification code shown on lines (India HSN/SAC). */
  itemCodeLabel: string | null;
  address: AddressFormat;
  numbering: { maxLength: number; defaultPattern: string };
  invoice: {
    /** Title when the seller is registered for tax, and when not. */
    titleRegistered: string;
    titleUnregistered: string;
    /** Currency in which the tax total must also be stated when the document is in another currency. */
    taxReportingCurrency: string | null;
    amountInWords: "indian" | "international" | null;
  };
  roundOffToWholeDefault: boolean;
  paymentMethods: PaymentMethod[];
  /** Hint shown next to "Bank transfer", e.g. "NEFT / RTGS / IMPS". */
  bankTransferHint: string;
}

const GENERIC_POSTAL = /^[A-Za-z0-9][A-Za-z0-9 -]{1,11}$/;

const IN: CountryPack = {
  country: "IN",
  name: "India",
  dedicated: true,
  currency: "INR",
  locale: "en-IN",
  timezone: "Asia/Kolkata",
  fyStartMonth: 4,
  taxRegimes: ["in_gst", "none"],
  taxLabel: "GST",
  registrationIdType: "IN_GSTIN",
  customerTaxIdTypes: ["IN_GSTIN", "IN_PAN"],
  // GST slabs effective 22 Sep 2025. [Verify] with a tax professional.
  defaultTaxCategories: [
    {
      name: "GST 0%",
      kind: "taxable",
      rates: [{ code: "GST", rate: "0" }],
      description: "Taxable supply at 0%",
    },
    { name: "GST 5%", kind: "taxable", rates: [{ code: "GST", rate: "5" }], description: "Merit rate" },
    { name: "GST 18%", kind: "taxable", rates: [{ code: "GST", rate: "18" }], description: "Standard rate" },
    { name: "GST 40%", kind: "taxable", rates: [{ code: "GST", rate: "40" }], description: "Special rate" },
    { name: "Exempt", kind: "exempt", rates: [], description: "Exempt supply: no GST charged" },
    {
      name: "Nil rated",
      kind: "zero_rated",
      rates: [],
      description: "Nil-rated supply: no GST charged",
      reportingCode: "nil_rated",
    },
    {
      name: "Non-GST",
      kind: "out_of_scope",
      rates: [],
      description: "Outside GST: no GST charged",
      reportingCode: "non_gst",
    },
  ],
  itemCodeLabel: "HSN/SAC",
  address: {
    regionLabel: "State",
    regionRequired: true,
    regions: IN_REGIONS,
    postalLabel: "PIN code",
    postalRequired: true,
    postalPattern: /^[1-9][0-9]{5}$/,
    postalExample: "560001",
  },
  // CGST Rule 46(b): at most 16 characters.
  numbering: { maxLength: 16, defaultPattern: "{PREFIX}/{FY}/{SEQ}" },
  invoice: {
    titleRegistered: "Tax Invoice",
    titleUnregistered: "Bill of Supply",
    taxReportingCurrency: null,
    amountInWords: "indian",
  },
  roundOffToWholeDefault: true,
  paymentMethods: ["bank_transfer", "upi", "card", "cheque", "cash", "online", "other"],
  bankTransferHint: "NEFT / RTGS / IMPS",
};

const AE: CountryPack = {
  country: "AE",
  name: "United Arab Emirates",
  dedicated: true,
  currency: "AED",
  locale: "en-AE",
  timezone: "Asia/Dubai",
  fyStartMonth: 1,
  taxRegimes: ["vat", "none"],
  taxLabel: "VAT",
  registrationIdType: "AE_TRN",
  customerTaxIdTypes: ["AE_TRN"],
  // Federal Decree-Law No. 8 of 2017: standard rate 5%. [Verify] with a tax adviser.
  defaultTaxCategories: [
    { name: "VAT 5%", kind: "taxable", rates: [{ code: "VAT", rate: "5" }], description: "Standard rate" },
    {
      name: "Zero rated",
      kind: "zero_rated",
      rates: [{ code: "VAT", rate: "0" }],
      description: "Zero-rated supply",
    },
    { name: "Exempt", kind: "exempt", rates: [], description: "Exempt supply" },
  ],
  itemCodeLabel: null,
  address: {
    regionLabel: "Emirate",
    regionRequired: true,
    regions: AE_REGIONS,
    postalLabel: "P.O. Box",
    postalRequired: false,
    postalPattern: /^\d{1,6}$/,
    postalExample: "12345",
  },
  numbering: { maxLength: 30, defaultPattern: "{PREFIX}-{YYYY}-{SEQ}" },
  invoice: {
    titleRegistered: "Tax Invoice",
    titleUnregistered: "Invoice",
    // VAT Executive Regulation Art. 59: VAT amount stated in AED.
    taxReportingCurrency: "AED",
    amountInWords: "international",
  },
  roundOffToWholeDefault: false,
  paymentMethods: ["bank_transfer", "card", "cheque", "cash", "online", "other"],
  bankTransferHint: "Bank transfer / UAEFTS",
};

const GB: CountryPack = {
  country: "GB",
  name: "United Kingdom",
  dedicated: true,
  currency: "GBP",
  locale: "en-GB",
  timezone: "Europe/London",
  fyStartMonth: 4,
  taxRegimes: ["vat", "none"],
  taxLabel: "VAT",
  registrationIdType: "GB_VAT",
  customerTaxIdTypes: ["GB_VAT"],
  // HMRC rates: standard 20%, reduced 5%, zero 0%. [Verify] with a tax adviser.
  defaultTaxCategories: [
    {
      name: "Standard 20%",
      kind: "taxable",
      rates: [{ code: "VAT", rate: "20" }],
      description: "Standard rate",
    },
    { name: "Reduced 5%", kind: "taxable", rates: [{ code: "VAT", rate: "5" }], description: "Reduced rate" },
    {
      name: "Zero rated",
      kind: "zero_rated",
      rates: [{ code: "VAT", rate: "0" }],
      description: "Zero-rated supply",
    },
    { name: "Exempt", kind: "exempt", rates: [], description: "Exempt supply" },
    {
      name: "Outside the scope",
      kind: "out_of_scope",
      rates: [],
      description: "Outside the scope of UK VAT",
    },
  ],
  itemCodeLabel: null,
  address: {
    regionLabel: "County",
    regionRequired: false,
    regions: null,
    postalLabel: "Postcode",
    postalRequired: true,
    postalPattern: /^(GIR ?0AA|[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2})$/i,
    postalExample: "SW1A 1AA",
  },
  numbering: { maxLength: 30, defaultPattern: "{PREFIX}-{YYYY}-{SEQ}" },
  invoice: {
    titleRegistered: "VAT Invoice",
    titleUnregistered: "Invoice",
    // VAT Notice 700/21: total VAT stated in sterling.
    taxReportingCurrency: "GBP",
    amountInWords: null,
  },
  roundOffToWholeDefault: false,
  paymentMethods: ["bank_transfer", "card", "direct_debit", "online", "cheque", "cash", "other"],
  bankTransferHint: "Faster Payments / BACS",
};

const US: CountryPack = {
  country: "US",
  name: "United States",
  dedicated: true,
  currency: "USD",
  locale: "en-US",
  timezone: "America/New_York",
  fyStartMonth: 1,
  taxRegimes: ["us_sales_tax", "none"],
  taxLabel: "Sales tax",
  registrationIdType: "US_SALES_TAX_PERMIT",
  customerTaxIdTypes: ["US_EIN", "US_SALES_TAX_PERMIT"],
  // Sales tax rates are per jurisdiction and configured by the organization; categories only say
  // whether an item is taxable.
  defaultTaxCategories: [
    { name: "Taxable", kind: "taxable", rates: [], description: "Taxable at the document's sales tax rate" },
    { name: "Non-taxable", kind: "exempt", rates: [], description: "Not subject to sales tax" },
  ],
  itemCodeLabel: null,
  address: {
    regionLabel: "State",
    regionRequired: true,
    regions: US_REGIONS,
    postalLabel: "ZIP code",
    postalRequired: true,
    postalPattern: /^\d{5}(-\d{4})?$/,
    postalExample: "94105",
  },
  numbering: { maxLength: 30, defaultPattern: "{PREFIX}-{YYYY}-{SEQ}" },
  invoice: {
    titleRegistered: "Invoice",
    titleUnregistered: "Invoice",
    taxReportingCurrency: null,
    amountInWords: null,
  },
  roundOffToWholeDefault: false,
  paymentMethods: ["bank_transfer", "card", "online", "cheque", "cash", "other"],
  bankTransferHint: "ACH / wire",
};

export const DEDICATED_PACKS: Readonly<Record<string, CountryPack>> = Object.freeze({ IN, AE, GB, US });

/** Home currency of countries whose currency is supported for documents; others default to USD. */
const COUNTRY_CURRENCY: Readonly<Record<string, string>> = Object.freeze({
  ...Object.fromEntries(
    "AT BE HR CY EE FI FR DE GR IE IT LV LT LU MT NL PT SK SI ES MC SM VA AD ME XK"
      .split(" ")
      .map((c) => [c, "EUR"]),
  ),
  SA: "SAR",
  QA: "QAR",
  KW: "KWD",
  BH: "BHD",
  OM: "OMR",
  JO: "JOD",
  EG: "EGP",
  CH: "CHF",
  LI: "CHF",
  SE: "SEK",
  NO: "NOK",
  DK: "DKK",
  PL: "PLN",
  CZ: "CZK",
  CA: "CAD",
  MX: "MXN",
  BR: "BRL",
  PR: "USD",
  SG: "SGD",
  MY: "MYR",
  ID: "IDR",
  TH: "THB",
  PH: "PHP",
  VN: "VND",
  HK: "HKD",
  CN: "CNY",
  JP: "JPY",
  KR: "KRW",
  AU: "AUD",
  NZ: "NZD",
  ZA: "ZAR",
  KE: "KES",
  NG: "NGN",
  LK: "LKR",
  NP: "NPR",
  BD: "BDT",
  PK: "PKR",
});

export function isCountryCode(code: string): boolean {
  return COUNTRIES.some((c) => c.code === code);
}

/**
 * The pack for a seller country: a dedicated pack where one exists, otherwise a generic pack.
 * The generic pack offers standard VAT/GST (the organization enters its own rate) or no tax,
 * free-text regions and a permissive postal code.
 */
export function getCountryPack(country: string): CountryPack {
  const code = country.toUpperCase();
  const dedicated = DEDICATED_PACKS[code];
  if (dedicated) return dedicated;
  const entry = COUNTRIES.find((c) => c.code === code);
  if (!entry) throw new Error(`Unknown country code: ${country}`);
  const eu = COUNTRY_CURRENCY[code] === "EUR" || ["SE", "DK", "PL", "CZ"].includes(code);
  return {
    country: code,
    name: entry.name,
    dedicated: false,
    currency: COUNTRY_CURRENCY[code] ?? "USD",
    locale: `en-${code}`,
    timezone: null,
    fyStartMonth: 1,
    taxRegimes: ["vat", "none"],
    taxLabel: "Tax",
    registrationIdType: eu ? "EU_VAT" : code === "SA" ? "SA_VAT" : "VAT",
    customerTaxIdTypes: eu ? ["EU_VAT", "OTHER"] : code === "SA" ? ["SA_VAT", "OTHER"] : ["VAT", "OTHER"],
    // No rates are assumed: the organization enters its standard rate at onboarding.
    defaultTaxCategories: [
      {
        name: "Zero rated",
        kind: "zero_rated",
        rates: [{ code: "VAT", rate: "0" }],
        description: "Zero-rated supply",
      },
      { name: "Exempt", kind: "exempt", rates: [], description: "Exempt supply" },
    ],
    itemCodeLabel: null,
    address: {
      regionLabel: "State / province / region",
      regionRequired: false,
      regions: null,
      postalLabel: "Postal code",
      postalRequired: false,
      postalPattern: GENERIC_POSTAL,
      postalExample: "",
    },
    numbering: { maxLength: 30, defaultPattern: "{PREFIX}-{YYYY}-{SEQ}" },
    invoice: {
      titleRegistered: "Tax Invoice",
      titleUnregistered: "Invoice",
      taxReportingCurrency: null,
      amountInWords: null,
    },
    roundOffToWholeDefault: false,
    paymentMethods: ["bank_transfer", "card", "online", "cheque", "cash", "other"],
    bankTransferHint: "Bank transfer",
  };
}

/** Countries whose rules are maintained in a dedicated pack. */
export const DEDICATED_COUNTRIES = Object.keys(DEDICATED_PACKS);
