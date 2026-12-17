/**
 * English message catalogue. Shared vocabulary of the product lives here, keyed by meaning, so
 * that country-specific wording is chosen in one place and other languages can be added later
 * by providing the same keys. English is the only shipped language (ADR-0006).
 *
 * Placeholders use {name}; see t() in ./index.ts.
 */
export const en = {
  nav: {
    overview: "Overview",
    customers: "Customers",
    sales: "Sales",
    billing: "Billing",
    administration: "Administration",
    dashboard: "Dashboard",
    activities: "Activities",
    leads: "Leads",
    companies: "Companies",
    contacts: "Contacts",
    deals: "Deals",
    quotations: "Quotations",
    salesOrders: "Sales orders",
    products: "Products",
    salesReport: "Sales report",
    reports: "Reports",
    notifications: "Notifications",
    automation: "Automation",
    invoices: "Invoices",
    payments: "Payments",
    onlinePayments: "Online payments",
    subscriptions: "Recurring billing",
    creditNotes: "Credit notes",
    receivables: "Receivables",
    organization: "Organization",
    pipelines: "Pipelines",
    taxRegistrations: "Tax registrations",
    taxCategories: "Tax categories",
    priceLists: "Price lists",
    salesSettings: "Sales settings",
    billingSettings: "Billing settings",
    paymentGateways: "Payment gateways",
    users: "Users & Access",
    teams: "Teams",
    roles: "Roles & Permissions",
    audit: "Audit log",
  },
  treatment: {
    regular: "Regular (within India)",
    sez_with_payment: "SEZ, with IGST",
    sez_lut: "SEZ, under LUT (no tax)",
    export_with_payment: "Export, with IGST",
    export_lut: "Export, under LUT (no tax)",
    standard: "Standard (VAT charged)",
    standard_us: "Taxable sale",
    zero_rated: "Zero-rated (export)",
    reverse_charge: "Reverse charge (customer accounts for VAT)",
    out_of_scope: "Outside the scope of VAT",
    exempt: "Exempt (resale or exemption certificate)",
    none: "No tax",
  },
  taxKind: {
    taxable: "Taxable",
    zero_rated: "Zero-rated or nil-rated",
    exempt: "Exempt",
    out_of_scope: "Outside the tax system",
  },
  taxStatus: {
    registered: "Business, registered for tax",
    unregistered: "Business, not registered for tax",
    consumer: "Individual consumer",
  },
  taxNote: {
    reverse_charge: "Reverse charge: the customer accounts for the tax.",
    zero_rated_supply: "Zero-rated supply: tax at 0%.",
    export_under_lut: "Export under LUT: no tax charged.",
    out_of_scope_supply: "Outside the scope of tax: no tax charged.",
  },
  paymentMethod: {
    bank_transfer: "Bank transfer",
    upi: "UPI",
    cheque: "Cheque",
    cash: "Cash",
    card: "Card",
    direct_debit: "Direct debit",
    online: "Online payment",
    other: "Other",
  },
  regime: {
    in_gst: "GST (India)",
    vat: "VAT",
    us_sales_tax: "US sales tax",
    none: "Not registered for tax",
  },
  money: {
    perCurrencyNote: "Each currency is totalled on its own; no amounts are converted.",
  },
} as const;

/** Shape every language file must provide. */
export type Messages = typeof en;
