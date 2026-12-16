import type { LucideIcon } from "lucide-react";
import { t } from "@/i18n";
import {
  BarChart3,
  Building2,
  ClipboardCheck,
  FileText,
  Package,
  Percent,
  Settings2,
  Tags,
  CalendarCheck,
  Contact,
  FileClock,
  KanbanSquare,
  LayoutDashboard,
  Receipt,
  Shield,
  UserCog,
  UserPlus,
  Users,
  Workflow,
  FileMinus,
  FileSpreadsheet,
  Hourglass,
  Wallet,
  Landmark,
  CreditCard,
  Globe,
  Repeat,
  LineChart,
  Bell,
  Zap,
} from "lucide-react";

/**
 * Sidebar navigation. An item shows only when the user has its permission (UI convenience;
 * the API enforces access). Sections for modules that are not built yet are not shown, so the
 * product never presents dead links.
 */
export interface NavItem {
  label: string;
  href: string;
  icon: LucideIcon;
  permission?: string;
}
export interface NavSection {
  title: string;
  items: NavItem[];
}

export const NAVIGATION: NavSection[] = [
  {
    title: t("nav.overview"),
    items: [
      { label: t("nav.dashboard"), href: "/dashboard", icon: LayoutDashboard },
      { label: t("nav.notifications"), href: "/notifications", icon: Bell },
      { label: t("nav.reports"), href: "/reports", icon: LineChart, permission: "report:read" },
      { label: t("nav.activities"), href: "/activities", icon: CalendarCheck, permission: "activity:read" },
    ],
  },
  {
    title: t("nav.customers"),
    items: [
      { label: t("nav.leads"), href: "/leads", icon: UserPlus, permission: "lead:read" },
      { label: t("nav.companies"), href: "/companies", icon: Building2, permission: "company:read" },
      { label: t("nav.contacts"), href: "/contacts", icon: Contact, permission: "contact:read" },
    ],
  },
  {
    title: t("nav.sales"),
    items: [
      { label: t("nav.deals"), href: "/deals", icon: KanbanSquare, permission: "deal:read" },
      { label: t("nav.quotations"), href: "/quotations", icon: FileText, permission: "quotation:read" },
      {
        label: t("nav.salesOrders"),
        href: "/sales-orders",
        icon: ClipboardCheck,
        permission: "sales_order:read",
      },
      { label: t("nav.products"), href: "/products", icon: Package, permission: "product:read" },
      { label: t("nav.salesReport"), href: "/reports/sales", icon: BarChart3, permission: "report:read" },
    ],
  },
  {
    title: t("nav.billing"),
    items: [
      { label: t("nav.invoices"), href: "/invoices", icon: FileSpreadsheet, permission: "invoice:read" },
      { label: t("nav.payments"), href: "/payments", icon: Wallet, permission: "payment:read" },
      { label: t("nav.onlinePayments"), href: "/online-payments", icon: Globe, permission: "payment:read" },
      { label: t("nav.subscriptions"), href: "/subscriptions", icon: Repeat, permission: "invoice:read" },
      { label: t("nav.creditNotes"), href: "/credit-notes", icon: FileMinus, permission: "credit_note:read" },
      { label: t("nav.receivables"), href: "/receivables", icon: Hourglass, permission: "receivable:read" },
    ],
  },
  {
    title: t("nav.administration"),
    items: [
      {
        label: t("nav.organization"),
        href: "/settings/organization",
        icon: Building2,
        permission: "org:read",
      },
      {
        label: t("nav.pipelines"),
        href: "/settings/pipelines",
        icon: Workflow,
        permission: "pipeline:manage",
      },
      {
        label: t("nav.taxRegistrations"),
        href: "/settings/tax-registrations",
        icon: Receipt,
        permission: "org:read",
      },
      { label: t("nav.taxCategories"), href: "/settings/taxes", icon: Percent, permission: "product:read" },
      { label: t("nav.priceLists"), href: "/settings/price-lists", icon: Tags, permission: "product:read" },
      { label: t("nav.salesSettings"), href: "/settings/sales", icon: Settings2, permission: "org:read" },
      {
        label: t("nav.billingSettings"),
        href: "/settings/billing",
        icon: Landmark,
        permission: "billing_settings:manage",
      },
      {
        label: t("nav.paymentGateways"),
        href: "/settings/online-payments",
        icon: CreditCard,
        permission: "billing_settings:manage",
      },
      { label: t("nav.automation"), href: "/settings/automation", icon: Zap, permission: "org:read" },
      { label: t("nav.users"), href: "/settings/members", icon: Users, permission: "member:read" },
      { label: t("nav.teams"), href: "/settings/teams", icon: UserCog, permission: "team:read" },
      { label: t("nav.roles"), href: "/settings/roles", icon: Shield, permission: "role:read" },
      { label: t("nav.audit"), href: "/settings/audit", icon: FileClock, permission: "audit:read" },
    ],
  },
];
