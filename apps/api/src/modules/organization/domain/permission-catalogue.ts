/**
 * The permission catalogue as people see it: VEYRA Sales modules, the actions each one offers, and
 * the permission keys behind every action. Screens are built from this (GET /access/catalogue), so
 * administrators work with "Leads: Create and edit" and never with "lead:write".
 *
 * Rules:
 *  - Every key listed here exists in the `permissions` table and is enforced by the API. Only
 *    actions that a module really has are listed (no empty Approve or Delete checkboxes).
 *  - An action may need another one (`requires`): editing leads needs seeing them. The API adds the
 *    required actions when a role is saved, with the same record access, so a role is never
 *    half-configured.
 *  - Record access (own / team / all) applies to actions marked `scoped`, which is decided by the
 *    permission catalogue in the database.
 *
 * Contract: docs/security/ACCESS_CONTROL.md.
 */
import type { RecordScope } from "./default-roles.js";

export type ActionKind = "view" | "create" | "edit" | "delete" | "assign" | "approve" | "export" | "manage";

export interface CatalogueAction {
  /** Stable id within the module, used by the UI. */
  key: string;
  kind: ActionKind;
  label: string;
  description: string;
  /** Permission keys granted together by this action. */
  permissions: string[];
  /** Other actions of the same module this one needs. */
  requires?: string[];
  /** Shown with a caution before saving: changes money, access or data that is hard to undo. */
  sensitive?: boolean;
}

export interface CatalogueModule {
  key: string;
  label: string;
  description: string;
  group: "Sales" | "Billing" | "Insights" | "Administration";
  actions: CatalogueAction[];
}

const view = (permission: string, what: string, extra = ""): CatalogueAction => ({
  key: "view",
  kind: "view",
  label: `View ${what}`,
  description: `Open and search ${what}${extra}.`,
  permissions: [permission],
});

const createEdit = (permission: string, what: string, extra = ""): CatalogueAction => ({
  key: "create_edit",
  kind: "edit",
  label: `Create and edit ${what}`,
  description: `Add new ${what} and change existing ones${extra}.`,
  permissions: [permission],
  requires: ["view"],
});

const assign = (permission: string, what: string): CatalogueAction => ({
  key: "assign",
  kind: "assign",
  label: `Assign ${what} to others`,
  description: `Hand ${what} over to colleagues. Record access decides who they can assign to: their team or anyone.`,
  permissions: [permission],
  requires: ["create_edit"],
});

export const PERMISSION_CATALOGUE: CatalogueModule[] = [
  {
    key: "dashboard",
    label: "Dashboard",
    description: "The home screen with targets, pipeline and follow-ups.",
    group: "Insights",
    actions: [
      {
        key: "view",
        kind: "view",
        label: "View dashboard",
        description: "See the dashboard. Figures still follow the person's access to each module.",
        permissions: ["dashboard:read"],
      },
    ],
  },
  {
    key: "leads",
    label: "Leads",
    description: "New enquiries before they become customers.",
    group: "Sales",
    actions: [
      view("lead:read", "leads"),
      createEdit("lead:write", "leads"),
      {
        key: "convert",
        kind: "edit",
        label: "Convert leads",
        description: "Turn a qualified lead into a company, contact and deal.",
        permissions: ["lead:convert"],
        requires: ["create_edit"],
      },
      assign("lead:assign", "leads"),
      {
        key: "delete",
        kind: "delete",
        label: "Archive and delete leads",
        description: "Remove leads that are spam or no longer relevant.",
        permissions: ["lead:delete"],
        requires: ["view"],
        sensitive: true,
      },
      {
        key: "import",
        kind: "manage",
        label: "Import leads from a spreadsheet",
        description: "Upload a CSV file to add many leads at once.",
        permissions: ["crm:import"],
        requires: ["create_edit"],
      },
      {
        key: "export",
        kind: "export",
        label: "Export customer data",
        description:
          "Download leads, companies, contacts and deals as CSV, limited to the records they can see.",
        permissions: ["crm:export"],
        requires: ["view"],
        sensitive: true,
      },
    ],
  },
  {
    key: "contacts",
    label: "Contacts",
    description: "People at customer and prospect companies.",
    group: "Sales",
    actions: [
      view("contact:read", "contacts"),
      createEdit("contact:write", "contacts", ", including archiving them"),
      assign("contact:assign", "contacts"),
    ],
  },
  {
    key: "companies",
    label: "Companies / Accounts",
    description: "Customer and prospect organizations, with their addresses and tax details.",
    group: "Sales",
    actions: [
      view("company:read", "companies", ", including their customer 360 view"),
      createEdit("company:write", "companies", ", including archiving them and portal access"),
      assign("company:assign", "companies"),
    ],
  },
  {
    key: "deals",
    label: "Deals / Opportunities",
    description: "Opportunities moving through the sales pipeline.",
    group: "Sales",
    actions: [
      view("deal:read", "deals"),
      createEdit("deal:write", "deals", ", move them between stages and mark them won or lost"),
      assign("deal:assign", "deals"),
    ],
  },
  {
    key: "pipeline",
    label: "Sales Pipeline",
    description: "The stages deals move through.",
    group: "Sales",
    actions: [
      {
        key: "manage",
        kind: "manage",
        label: "Configure pipelines and stages",
        description: "Add, rename and reorder pipelines and their stages. Affects everyone.",
        permissions: ["pipeline:manage"],
        sensitive: true,
      },
    ],
  },
  {
    key: "activities",
    label: "Tasks and Activities",
    description: "Calls, meetings, tasks and follow-ups.",
    group: "Sales",
    actions: [
      view("activity:read", "tasks and activities"),
      createEdit("activity:write", "tasks and activities", " and mark them done"),
      assign("activity:assign", "tasks and activities"),
    ],
  },
  {
    key: "products",
    label: "Products and Services",
    description: "What you sell, with prices and taxes.",
    group: "Sales",
    actions: [
      view("product:read", "products, services and price lists"),
      createEdit("product:write", "products, services and price lists"),
      {
        key: "view_cost",
        kind: "view",
        label: "See cost prices and margins",
        description: "Show purchase cost and margin next to selling prices.",
        permissions: ["product:read_cost"],
        requires: ["view"],
        sensitive: true,
      },
      {
        key: "manage_tax",
        kind: "manage",
        label: "Manage tax categories and rates",
        description: "Change how tax is calculated on quotations and invoices.",
        permissions: ["tax:manage"],
        requires: ["view"],
        sensitive: true,
      },
    ],
  },
  {
    key: "quotations",
    label: "Quotations",
    description: "Price proposals sent to customers.",
    group: "Sales",
    actions: [
      view("quotation:read", "quotations"),
      createEdit("quotation:write", "draft quotations"),
      {
        key: "send",
        kind: "approve",
        label: "Send quotations and record responses",
        description: "Email quotations to customers and mark them accepted or declined.",
        permissions: ["quotation:send"],
        requires: ["create_edit"],
      },
      assign("quotation:assign", "quotations"),
    ],
  },
  {
    key: "sales_orders",
    label: "Sales Orders",
    description: "Confirmed orders created from accepted quotations.",
    group: "Sales",
    actions: [view("sales_order:read", "sales orders"), createEdit("sales_order:write", "sales orders")],
  },
  {
    key: "invoices",
    label: "Invoices",
    description: "Tax invoices, recurring billing, credit and debit notes.",
    group: "Billing",
    actions: [
      view("invoice:read", "invoices and subscriptions"),
      createEdit("invoice:write", "draft invoices and subscriptions"),
      {
        key: "issue",
        kind: "approve",
        label: "Approve and issue invoices",
        description:
          "Finalize an invoice so it gets its number and can be sent. Issued invoices cannot be edited.",
        permissions: ["invoice:issue"],
        requires: ["create_edit"],
        sensitive: true,
      },
      {
        key: "void",
        kind: "approve",
        label: "Void issued invoices",
        description: "Cancel an issued invoice. It stays on record as void.",
        permissions: ["invoice:void"],
        requires: ["view"],
        sensitive: true,
      },
      assign("invoice:assign", "invoices and subscriptions"),
      {
        key: "credit_view",
        kind: "view",
        label: "View credit and debit notes",
        description: "See adjustments made against invoices.",
        permissions: ["credit_note:read"],
      },
      {
        key: "credit_write",
        kind: "approve",
        label: "Create and issue credit and debit notes",
        description: "Reduce or increase what a customer owes on an issued invoice.",
        permissions: ["credit_note:write"],
        requires: ["credit_view"],
        sensitive: true,
      },
    ],
  },
  {
    key: "payments",
    label: "Payments",
    description: "Money received, online payments and what customers still owe.",
    group: "Billing",
    actions: [
      {
        key: "view",
        kind: "view",
        label: "View payments",
        description: "See recorded and online payments.",
        permissions: ["payment:read"],
      },
      {
        key: "record",
        kind: "create",
        label: "Record payments",
        description: "Record money received and allocate it to invoices.",
        permissions: ["payment:record"],
        requires: ["view"],
        sensitive: true,
      },
      {
        key: "reverse",
        kind: "approve",
        label: "Reverse payments and record refunds",
        description: "Undo a recorded payment or pay money back to a customer.",
        permissions: ["payment:reverse"],
        requires: ["view"],
        sensitive: true,
      },
      {
        key: "receivables",
        kind: "view",
        label: "View receivables and statements",
        description: "See outstanding balances, ageing and customer statements.",
        permissions: ["receivable:read"],
      },
    ],
  },
  {
    key: "reports",
    label: "Reports and Analytics",
    description: "Sales, pipeline and billing reports.",
    group: "Insights",
    actions: [
      {
        key: "view",
        kind: "view",
        label: "View reports",
        description: "Open reports. Each report only includes the records the person can see.",
        permissions: ["report:read"],
      },
      {
        key: "export",
        kind: "export",
        label: "Download reports",
        description: "Save reports as CSV files.",
        permissions: ["report:export"],
        requires: ["view"],
        sensitive: true,
      },
    ],
  },
  {
    key: "settings",
    label: "Settings",
    description: "Organization profile, tax registrations, billing and integrations.",
    group: "Administration",
    actions: [
      {
        key: "view",
        kind: "view",
        label: "View organization settings",
        description: "See the organization profile, tax registrations and sales settings.",
        permissions: ["org:read"],
      },
      {
        key: "manage",
        kind: "manage",
        label: "Change organization settings",
        description: "Edit the organization profile, tax registrations, sales settings and automation.",
        permissions: ["org:manage"],
        requires: ["view"],
        sensitive: true,
      },
      {
        key: "billing",
        kind: "manage",
        label: "Manage billing settings and payment gateways",
        description: "Invoice numbering, templates, payment methods and online payment keys.",
        permissions: ["billing_settings:manage"],
        sensitive: true,
      },
      {
        key: "integrations",
        kind: "manage",
        label: "Manage API keys and webhooks",
        description: "Connect VEYRA Sales to other systems.",
        permissions: ["integration:manage"],
        sensitive: true,
      },
      {
        key: "audit",
        kind: "view",
        label: "View the audit log",
        description: "See who changed what, and when.",
        permissions: ["audit:read"],
      },
    ],
  },
  {
    key: "users",
    label: "User Management",
    description: "People, teams, roles and invitations.",
    group: "Administration",
    actions: [
      {
        key: "view",
        kind: "view",
        label: "View users and teams",
        description: "See who is in the organization, their roles and their teams.",
        permissions: ["member:read", "team:read"],
      },
      {
        key: "invite",
        kind: "create",
        label: "Invite users",
        description:
          "Send invitations, resend them and revoke them. They can only give roles within their own access.",
        permissions: ["member:invite"],
        requires: ["view"],
        sensitive: true,
      },
      {
        key: "manage",
        kind: "manage",
        label: "Change roles and deactivate users",
        description: "Change someone's role, and deactivate or reactivate their access.",
        permissions: ["member:manage"],
        requires: ["view"],
        sensitive: true,
      },
      {
        key: "teams",
        kind: "manage",
        label: "Manage teams",
        description: 'Create teams and choose their members. Teams decide what "team records" means.',
        permissions: ["team:manage"],
        requires: ["view"],
        sensitive: true,
      },
      {
        key: "roles_view",
        kind: "view",
        label: "View roles and permissions",
        description: "See what each role can do.",
        permissions: ["role:read"],
      },
      {
        key: "roles_manage",
        kind: "manage",
        label: "Create and edit roles",
        description:
          "Create, change, duplicate and deactivate roles. They can only grant access they have themselves.",
        permissions: ["role:manage"],
        requires: ["roles_view"],
        sensitive: true,
      },
    ],
  },
];

/** The record-access levels in plain words. */
export const RECORD_SCOPES: { key: RecordScope; label: string; description: string }[] = [
  {
    key: "own",
    label: "Only their records",
    description: "Records they own or that are assigned to them.",
  },
  {
    key: "team",
    label: "Their team's records",
    description: "Records owned by or assigned to anyone in the teams they belong to.",
  },
  {
    key: "all",
    label: "All records",
    description: "Every record in the organization.",
  },
];

/** permission key -> the keys it needs (from `requires`), across the whole catalogue. */
export function impliedPermissions(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const m of PERMISSION_CATALOGUE) {
    const byKey = new Map(m.actions.map((a) => [a.key, a]));
    for (const a of m.actions) {
      const needs = (a.requires ?? []).flatMap((r) => byKey.get(r)?.permissions ?? []);
      for (const p of a.permissions) out.set(p, [...new Set([...(out.get(p) ?? []), ...needs])]);
    }
  }
  return out;
}

/** Every permission key the catalogue exposes. */
export function cataloguePermissionKeys(): string[] {
  return [...new Set(PERMISSION_CATALOGUE.flatMap((m) => m.actions.flatMap((a) => a.permissions)))];
}

export const SENSITIVE_PERMISSIONS = new Set(
  PERMISSION_CATALOGUE.flatMap((m) => m.actions.filter((a) => a.sensitive).flatMap((a) => a.permissions)),
);
