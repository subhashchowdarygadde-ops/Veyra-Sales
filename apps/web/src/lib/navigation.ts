import type { LucideIcon } from "lucide-react";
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
  IndianRupee,
  Landmark,
} from "lucide-react";

/**
 * Sidebar navigation. An item shows only when the user has its permission (UI convenience;
 * the API enforces access). Sections for modules that are not built yet are not shown, so the
 * product never presents dead links. Planned next: Analytics and automation (docs/BLUEPRINT.md §6).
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
    title: "Overview",
    items: [
      { label: "Dashboard", href: "/dashboard", icon: LayoutDashboard },
      { label: "Activities", href: "/activities", icon: CalendarCheck, permission: "activity:read" },
    ],
  },
  {
    title: "Customers",
    items: [
      { label: "Leads", href: "/leads", icon: UserPlus, permission: "lead:read" },
      { label: "Companies", href: "/companies", icon: Building2, permission: "company:read" },
      { label: "Contacts", href: "/contacts", icon: Contact, permission: "contact:read" },
    ],
  },
  {
    title: "Sales",
    items: [
      { label: "Deals", href: "/deals", icon: KanbanSquare, permission: "deal:read" },
      { label: "Quotations", href: "/quotations", icon: FileText, permission: "quotation:read" },
      { label: "Sales orders", href: "/sales-orders", icon: ClipboardCheck, permission: "sales_order:read" },
      { label: "Products", href: "/products", icon: Package, permission: "product:read" },
      { label: "Sales report", href: "/reports/sales", icon: BarChart3, permission: "report:read" },
    ],
  },
  {
    title: "Billing",
    items: [
      { label: "Invoices", href: "/invoices", icon: FileSpreadsheet, permission: "invoice:read" },
      { label: "Payments", href: "/payments", icon: IndianRupee, permission: "payment:read" },
      { label: "Credit notes", href: "/credit-notes", icon: FileMinus, permission: "credit_note:read" },
      { label: "Receivables", href: "/receivables", icon: Hourglass, permission: "receivable:read" },
    ],
  },
  {
    title: "Administration",
    items: [
      { label: "Organization", href: "/settings/organization", icon: Building2, permission: "org:read" },
      { label: "Pipelines", href: "/settings/pipelines", icon: Workflow, permission: "pipeline:manage" },
      { label: "GST registrations", href: "/settings/gst", icon: Receipt, permission: "org:read" },
      { label: "Tax categories", href: "/settings/taxes", icon: Percent, permission: "product:read" },
      { label: "Price lists", href: "/settings/price-lists", icon: Tags, permission: "product:read" },
      { label: "Sales settings", href: "/settings/sales", icon: Settings2, permission: "org:read" },
      {
        label: "Billing settings",
        href: "/settings/billing",
        icon: Landmark,
        permission: "billing_settings:manage",
      },
      { label: "Users", href: "/settings/members", icon: Users, permission: "member:read" },
      { label: "Teams", href: "/settings/teams", icon: UserCog, permission: "team:read" },
      { label: "Roles & permissions", href: "/settings/roles", icon: Shield, permission: "role:read" },
      { label: "Audit log", href: "/settings/audit", icon: FileClock, permission: "audit:read" },
    ],
  },
];
