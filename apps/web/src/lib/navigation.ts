import type { LucideIcon } from "lucide-react";
import { Building2, FileClock, LayoutDashboard, Receipt, Shield, UserCog, Users } from "lucide-react";

/**
 * Sidebar navigation. An item shows only when the user has its permission (UI convenience;
 * the API enforces access). Sections for modules that are not built yet are not shown, so the
 * product never presents dead links. Planned sections: Customers, Sales, Billing, Analytics
 * (docs/BLUEPRINT.md §6).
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
  { title: "Overview", items: [{ label: "Dashboard", href: "/dashboard", icon: LayoutDashboard }] },
  {
    title: "Administration",
    items: [
      { label: "Organization", href: "/settings/organization", icon: Building2, permission: "org:read" },
      { label: "GST registrations", href: "/settings/gst", icon: Receipt, permission: "org:read" },
      { label: "Users", href: "/settings/members", icon: Users, permission: "member:read" },
      { label: "Teams", href: "/settings/teams", icon: UserCog, permission: "team:read" },
      { label: "Roles & permissions", href: "/settings/roles", icon: Shield, permission: "role:read" },
      { label: "Audit log", href: "/settings/audit", icon: FileClock, permission: "audit:read" },
    ],
  },
];
