/**
 * Roles & permissions and Users & Access: API shapes and the helpers that turn a role's grants
 * into module/action selections and back. The catalogue (GET /access/catalogue) is the single
 * source of modules, actions and wording; nothing here hard-codes permission keys.
 */
export type Scope = "own" | "team" | "all";

export interface CatalogueAction {
  key: string;
  kind: "view" | "create" | "edit" | "delete" | "assign" | "approve" | "export" | "manage";
  label: string;
  description: string;
  permissions: string[];
  requires: string[];
  sensitive: boolean;
  scoped: boolean;
}
export interface CatalogueModule {
  key: string;
  label: string;
  description: string;
  group: "Sales" | "Billing" | "Insights" | "Administration";
  actions: CatalogueAction[];
}
export interface Grant {
  permission: string;
  scope: Scope | null;
}
export interface RoleTemplate {
  key: string;
  name: string;
  description: string;
  grants: Grant[];
}
export interface Catalogue {
  modules: CatalogueModule[];
  scopes: { key: Scope; label: string; description: string }[];
  templates: RoleTemplate[];
}

export interface Role {
  id: string;
  key: string;
  name: string;
  description: string;
  is_system: boolean;
  status: "active" | "inactive";
  template_key: string | null;
  member_count: number;
  open_invitation_count: number;
  created_at: string;
  updated_at: string;
  grants: Grant[];
}

export interface DirectoryMember {
  id: string;
  user_id: string;
  email: string;
  name: string;
  status: "active" | "disabled";
  joined_at: string;
  last_login_at: string | null;
  roles: { id: string; key: string; name: string }[];
}
export interface Directory {
  items: DirectoryMember[];
  total: number;
  page: number;
  limit: number;
  counts: { active: number; disabled: number };
}

export type InvitationStatus = "pending" | "expired" | "accepted" | "revoked";
export interface Invitation {
  id: string;
  email: string;
  name: string | null;
  role_id: string;
  role_name: string;
  status: InvitationStatus;
  expires_at: string;
  created_at: string;
  last_sent_at: string;
  send_count: number;
  accepted_at: string | null;
  revoked_at: string | null;
  invited_by_name: string;
  accepted_by_name: string | null;
}

export type PreviewStatus =
  | "ready"
  | "invalid"
  | "duplicate"
  | "already_member"
  | "deactivated_member"
  | "already_invited"
  | "expired_invitation";
export interface PreviewRow {
  row: number;
  email: string;
  name: string | null;
  role_id: string | null;
  role_name: string | null;
  status: PreviewStatus;
  message: string | null;
  warnings: string[];
  role_issue: string | null;
  invitation_id: string | null;
}
export interface Preview {
  rows: PreviewRow[];
  summary: Record<string, number>;
}
export interface BulkResult {
  batch_id: string;
  sent: number;
  skipped: number;
  results: {
    email: string;
    status: "sent" | "resent" | "skipped";
    reason?: string;
    invitation_id?: string;
    accept_url?: string;
  }[];
}

/** module key -> action key -> scope ("granted" for unscoped actions). Absent = not granted. */
export type Selection = Record<string, Record<string, Scope | "granted">>;

const RANK: Record<Scope, number> = { own: 1, team: 2, all: 3 };
export const widest = (a: Scope | null | undefined, b: Scope | null | undefined): Scope | null =>
  !a ? (b ?? null) : !b ? a : RANK[a] >= RANK[b] ? a : b;

/** An action is selected when the role holds every permission behind it. */
export function grantsToSelection(catalogue: Catalogue, grants: Grant[]): Selection {
  const held = new Map(grants.map((g) => [g.permission, g.scope]));
  const out: Selection = {};
  for (const m of catalogue.modules) {
    for (const a of m.actions) {
      if (!a.permissions.every((p) => held.has(p))) continue;
      const scope = a.permissions.reduce<Scope | null>((s, p) => widest(s, held.get(p)), null);
      (out[m.key] ??= {})[a.key] = a.scoped ? (scope ?? "own") : "granted";
    }
  }
  return out;
}

export function selectionToGrants(catalogue: Catalogue, sel: Selection): Grant[] {
  const out = new Map<string, Scope | null>();
  for (const m of catalogue.modules) {
    for (const a of m.actions) {
      const v = sel[m.key]?.[a.key];
      if (!v) continue;
      for (const p of a.permissions) out.set(p, widest(out.get(p), v === "granted" ? null : v));
    }
  }
  return [...out].map(([permission, scope]) => ({ permission, scope }));
}

/** Turn an action on, with the actions it needs (same record access); off, with those that need it. */
export function toggleAction(
  module: CatalogueModule,
  sel: Selection,
  actionKey: string,
  on: boolean,
  defaultScope: Scope,
): Selection {
  const mod = { ...(sel[module.key] ?? {}) };
  const byKey = new Map(module.actions.map((a) => [a.key, a]));
  if (on) {
    const add = (key: string, scope: Scope) => {
      const a = byKey.get(key);
      if (!a) return;
      const current = mod[key];
      if (a.scoped) {
        const next = widest(current === "granted" ? null : current, scope)!;
        mod[key] = next;
      } else mod[key] = "granted";
      for (const r of a.requires) add(r, scope);
    };
    const existing = Object.values(mod).find((v): v is Scope => v !== "granted");
    add(actionKey, existing ?? defaultScope);
  } else {
    const remove = (key: string) => {
      delete mod[key];
      for (const a of module.actions) if (a.requires.includes(key) && mod[a.key]) remove(a.key);
    };
    remove(actionKey);
  }
  const next = { ...sel };
  if (Object.keys(mod).length) next[module.key] = mod;
  else delete next[module.key];
  return next;
}

export function setModuleScope(module: CatalogueModule, sel: Selection, scope: Scope): Selection {
  const mod = { ...(sel[module.key] ?? {}) };
  for (const a of module.actions) if (a.scoped && mod[a.key]) mod[a.key] = scope;
  return { ...sel, [module.key]: mod };
}

/** The record access shown for a module: one scope, "mixed", or null when nothing scoped is on. */
export function moduleScope(module: CatalogueModule, sel: Selection): Scope | "mixed" | null {
  const scopes = new Set(
    module.actions.filter((a) => a.scoped && sel[module.key]?.[a.key]).map((a) => sel[module.key]![a.key]),
  );
  if (!scopes.size) return null;
  return scopes.size === 1 ? ([...scopes][0] as Scope) : "mixed";
}

export const SCOPE_SHORT: Record<Scope, string> = {
  own: "Only their records",
  team: "Their team's records",
  all: "All records",
};

/** "Leads (5 of 7) · Deals (all) …" style summary lines for a role. */
export function summarize(catalogue: Catalogue, grants: Grant[]) {
  const sel = grantsToSelection(catalogue, grants);
  return catalogue.modules
    .filter((m) => sel[m.key])
    .map((m) => {
      const actions = m.actions.filter((a) => sel[m.key]![a.key]);
      const scope = moduleScope(m, sel);
      return {
        module: m,
        actions,
        full: actions.length === m.actions.length,
        scope,
      };
    });
}

/** Sensitive actions granted in `after` but not in `before` (for the save warning). */
export function newlySensitive(catalogue: Catalogue, before: Selection, after: Selection) {
  const out: { module: string; action: string }[] = [];
  for (const m of catalogue.modules)
    for (const a of m.actions)
      if (a.sensitive && after[m.key]?.[a.key] && !before[m.key]?.[a.key])
        out.push({ module: m.label, action: a.label });
  return out;
}

/** Actions whose record access grew (own -> team, team -> all). */
export function widenedScopes(catalogue: Catalogue, before: Selection, after: Selection) {
  const out: { module: string; action: string; to: Scope }[] = [];
  for (const m of catalogue.modules)
    for (const a of m.actions) {
      const b = before[m.key]?.[a.key];
      const n = after[m.key]?.[a.key];
      if (a.scoped && b && n && b !== "granted" && n !== "granted" && RANK[n] > RANK[b])
        out.push({ module: m.label, action: a.label, to: n });
    }
  return out;
}

export function countActions(sel: Selection) {
  return Object.values(sel).reduce((n, m) => n + Object.keys(m).length, 0);
}

export const INVITATION_STATUS: Record<
  InvitationStatus,
  { label: string; tone: "info" | "warning" | "success" | "neutral" }
> = {
  pending: { label: "Pending", tone: "info" },
  expired: { label: "Expired", tone: "warning" },
  accepted: { label: "Accepted", tone: "success" },
  revoked: { label: "Revoked", tone: "neutral" },
};

export const PREVIEW_STATUS: Record<
  PreviewStatus,
  { label: string; tone: "success" | "danger" | "warning" | "neutral" | "info" }
> = {
  ready: { label: "Ready", tone: "success" },
  expired_invitation: { label: "Will re-invite", tone: "info" },
  invalid: { label: "Invalid email", tone: "danger" },
  duplicate: { label: "Duplicate", tone: "neutral" },
  already_member: { label: "Already a member", tone: "neutral" },
  deactivated_member: { label: "Deactivated member", tone: "warning" },
  already_invited: { label: "Already invited", tone: "warning" },
};

/** Rows that will be sent: ready or re-invite, with a role. */
export const sendable = (r: PreviewRow) =>
  (r.status === "ready" || r.status === "expired_invitation") && Boolean(r.role_id);
