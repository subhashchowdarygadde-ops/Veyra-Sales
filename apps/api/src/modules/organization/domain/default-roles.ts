/**
 * System roles seeded into every new organization. Organizations may add custom roles;
 * system roles can be viewed but not edited or deleted (keeps upgrades predictable).
 *
 * Scope applies to permissions marked `scoped` in the permission catalogue
 * (database/migrations/0001_platform.up.sql): own = records owned by the user,
 * team = records owned by anyone in the user's teams, all = whole organization.
 */
export type RecordScope = "own" | "team" | "all";

export interface RoleTemplate {
  key: string;
  name: string;
  description: string;
  /** permission key -> scope (ignored for unscoped permissions). "*" = every permission. */
  grants: Record<string, RecordScope> | "*";
}

const crm = (scope: RecordScope, ...actions: string[]) =>
  Object.fromEntries(
    ["lead", "company", "contact", "deal", "activity"].flatMap((r) =>
      actions.map((a) => [`${r}:${a}`, scope] as const),
    ),
  );

const read = (...keys: string[]) => Object.fromEntries(keys.map((k) => [k, "all" as RecordScope]));

export const SYSTEM_ROLES: RoleTemplate[] = [
  {
    key: "owner",
    name: "Organization Owner",
    description: "Full access, including ownership-level settings.",
    grants: "*",
  },
  {
    key: "admin",
    name: "Administrator",
    description: "Full access to all modules and settings.",
    grants: "*",
  },
  {
    key: "sales_manager",
    name: "Sales Manager",
    description: "Manages the sales team's leads, deals and quotations.",
    grants: {
      ...read(
        "org:read",
        "member:read",
        "team:read",
        "role:read",
        "product:read",
        "payment:read",
        "receivable:read",
        "report:read",
      ),
      ...crm("team", "read", "write"),
      "lead:convert": "team",
      "lead:delete": "team",
      "pipeline:manage": "all",
      "crm:export": "all",
      "crm:import": "all",
      "quotation:read": "team",
      "quotation:write": "team",
      "quotation:send": "team",
      "sales_order:read": "team",
      "sales_order:write": "team",
      "invoice:read": "team",
    },
  },
  {
    key: "sales_rep",
    name: "Sales Representative",
    description: "Works their own leads, deals, activities and quotations.",
    grants: {
      ...read("org:read", "member:read", "team:read", "product:read", "report:read"),
      ...crm("own", "read", "write"),
      "company:read": "team",
      "contact:read": "team",
      "lead:convert": "own",
      "quotation:read": "own",
      "quotation:write": "own",
      "quotation:send": "own",
      "sales_order:read": "own",
      "sales_order:write": "own",
      "invoice:read": "own",
    },
  },
  {
    key: "billing_manager",
    name: "Billing Manager",
    description: "Owns invoicing, payments, credit notes and billing settings.",
    grants: {
      ...read(
        "org:read",
        "member:read",
        "team:read",
        "role:read",
        "deal:read",
        "quotation:read",
        "product:read",
        "product:write",
        "product:read_cost",
        "tax:manage",
        "sales_order:read",
        "sales_order:write",
        "invoice:read",
        "invoice:write",
        "invoice:issue",
        "invoice:void",
        "payment:read",
        "payment:record",
        "payment:reverse",
        "credit_note:read",
        "credit_note:write",
        "receivable:read",
        "report:read",
        "billing_settings:manage",
        "company:read",
        "company:write",
        "contact:read",
        "contact:write",
      ),
    },
  },
  {
    key: "billing_executive",
    name: "Billing Executive",
    description: "Raises invoices and records payments.",
    grants: {
      ...read(
        "org:read",
        "member:read",
        "company:read",
        "contact:read",
        "product:read",
        "quotation:read",
        "sales_order:read",
        "invoice:read",
        "invoice:write",
        "invoice:issue",
        "payment:read",
        "payment:record",
        "credit_note:read",
        "receivable:read",
      ),
    },
  },
  {
    key: "viewer",
    name: "Viewer",
    description: "Read-only access to sales and billing records.",
    grants: {
      ...read(
        "org:read",
        "member:read",
        "team:read",
        "role:read",
        "lead:read",
        "company:read",
        "contact:read",
        "deal:read",
        "activity:read",
        "product:read",
        "quotation:read",
        "sales_order:read",
        "invoice:read",
        "payment:read",
        "credit_note:read",
        "receivable:read",
        "report:read",
      ),
    },
  },
];

export const SCOPE_RANK: Record<RecordScope, number> = { own: 1, team: 2, all: 3 };
