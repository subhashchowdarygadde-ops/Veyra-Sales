/**
 * Role templates. At onboarding every organization gets the roles in SEEDED_ROLE_KEYS. Owner and
 * Administrator are locked (is_system): they always hold every permission, which guarantees an
 * organization can never lock itself out. Every other seeded role is an ordinary role the
 * organization can rename, edit, duplicate or deactivate. ROLE_TEMPLATES is also the library the
 * Roles & Permissions wizard offers as starting points.
 *
 * Scope applies to permissions marked `scoped` in the permission catalogue
 * (database/migrations/0001_platform.up.sql): own = records owned by (assigned to) the user,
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

const BASE_TEMPLATES: RoleTemplate[] = [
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

/** Further starting points for the wizard; not seeded. */
const LIBRARY_TEMPLATES: RoleTemplate[] = [
  {
    key: "sales_admin",
    name: "Sales Administrator",
    description: "Runs the sales workspace: all sales records, pipelines, products, users and teams.",
    grants: {
      ...read(
        "org:read",
        "member:read",
        "member:invite",
        "member:manage",
        "team:read",
        "team:manage",
        "role:read",
        "product:read",
        "product:write",
        "report:read",
        "audit:read",
      ),
      ...crm("all", "read", "write"),
      "lead:convert": "all",
      "lead:delete": "all",
      "pipeline:manage": "all",
      "crm:export": "all",
      "crm:import": "all",
      "quotation:read": "all",
      "quotation:write": "all",
      "quotation:send": "all",
      "sales_order:read": "all",
      "sales_order:write": "all",
      "invoice:read": "all",
    },
  },
  {
    key: "regional_sales_manager",
    name: "Regional Sales Manager",
    description: "Leads a regional team: sees and reassigns their team's leads, deals and quotations.",
    grants: {
      ...read("org:read", "member:read", "team:read", "product:read", "receivable:read", "report:read"),
      ...crm("team", "read", "write"),
      "lead:convert": "team",
      "quotation:read": "team",
      "quotation:write": "team",
      "quotation:send": "team",
      "sales_order:read": "team",
      "invoice:read": "team",
    },
  },
  {
    key: "account_executive",
    name: "Account Executive",
    description: "Closes their own deals and manages their accounts; can see the team's customers.",
    grants: {
      ...read("org:read", "member:read", "team:read", "product:read", "report:read"),
      ...crm("own", "read", "write"),
      "company:read": "team",
      "contact:read": "team",
      "deal:read": "team",
      "lead:convert": "own",
      "quotation:read": "own",
      "quotation:write": "own",
      "quotation:send": "own",
      "sales_order:read": "own",
      "sales_order:write": "own",
      "invoice:read": "own",
      "receivable:read": "all",
    },
  },
  {
    key: "sales_operations",
    name: "Sales Operations",
    description: "Keeps sales data clean: imports, exports, pipelines, products and reports.",
    grants: {
      ...read(
        "org:read",
        "member:read",
        "team:read",
        "role:read",
        "product:read",
        "product:write",
        "tax:manage",
        "report:read",
      ),
      ...crm("all", "read", "write"),
      "lead:delete": "all",
      "lead:convert": "all",
      "pipeline:manage": "all",
      "crm:export": "all",
      "crm:import": "all",
      "quotation:read": "all",
      "sales_order:read": "all",
    },
  },
  {
    key: "finance_billing",
    name: "Finance & Billing",
    description: "Invoices, payments, credit notes and receivables for the whole organization.",
    grants: {
      ...read(
        "org:read",
        "member:read",
        "team:read",
        "company:read",
        "contact:read",
        "deal:read",
        "product:read",
        "quotation:read",
        "sales_order:read",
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
      ),
    },
  },
  {
    key: "read_only",
    name: "Read-only User",
    description: "Can look at sales and billing records but cannot change anything.",
    grants: {
      ...read(
        "org:read",
        "member:read",
        "team:read",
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

/**
 * Permissions every template gets on top of its list, mirroring migration 0012's backfill:
 * the dashboard for everyone, report downloads with reports, and assigning records to others
 * wherever the template can edit them (same record scope).
 */
function withDerived(t: RoleTemplate): RoleTemplate {
  if (t.grants === "*") return t;
  const g: Record<string, RecordScope> = { ...t.grants, "dashboard:read": "all" };
  if (g["report:read"]) g["report:export"] = "all";
  for (const entity of ["lead", "company", "contact", "deal", "activity", "quotation", "invoice"]) {
    const write = g[`${entity}:write`];
    if (write) g[`${entity}:assign`] = write;
  }
  return { ...t, grants: g };
}

/** Roles created for every new organization, in this order. */
export const SYSTEM_ROLES: RoleTemplate[] = BASE_TEMPLATES.map(withDerived);

/** Keys of the locked full-access roles. */
export const LOCKED_ROLE_KEYS = new Set(["owner", "admin"]);

/** Every template the wizard offers (seeded ones first), without the locked roles. */
export const ROLE_TEMPLATES: RoleTemplate[] = [...BASE_TEMPLATES, ...LIBRARY_TEMPLATES]
  .filter((t) => !LOCKED_ROLE_KEYS.has(t.key))
  .map(withDerived);
