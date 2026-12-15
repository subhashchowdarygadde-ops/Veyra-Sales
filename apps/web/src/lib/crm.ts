import { COUNTRIES, regionName } from "@veyra-sales/country-packs";
import type { Tone } from "@/components/ui";
import { t } from "@/i18n";

/** CRM record shapes as returned by the API (docs/api/API_DOCUMENTATION.md, CRM section). */
export interface Lead {
  id: string;
  number: string;
  first_name: string;
  last_name: string | null;
  company_name: string | null;
  email: string | null;
  phone: string | null;
  alternate_phone: string | null;
  job_title: string | null;
  website: string | null;
  source: string | null;
  status: LeadStatus;
  industry: string | null;
  company_size: string | null;
  country: string | null;
  region_code: string | null;
  city: string | null;
  description: string | null;
  score: number;
  lost_reason: string | null;
  last_contacted_at: string | null;
  next_follow_up_at: string | null;
  owner_member_id: string;
  converted_at: string | null;
  converted_company_id: string | null;
  converted_contact_id: string | null;
  converted_deal_id: string | null;
  archived_at: string | null;
  created_at: string;
  tags: string[];
}
export type LeadStatus = "new" | "contacted" | "qualified" | "unqualified" | "converted" | "lost";

export interface Company {
  id: string;
  name: string;
  legal_name: string | null;
  website: string | null;
  domain: string | null;
  industry: string | null;
  company_size: string | null;
  tax_status: TaxStatus;
  /** India GST only: composition dealer or SEZ unit. */
  tax_detail: "composition" | "sez" | null;
  tax_id_type: string | null;
  tax_id: string | null;
  other_tax_ids: { type: string; value: string }[];
  tax_exempt: boolean;
  /** Billing currency for this customer; null means the organization's. */
  default_currency: string | null;
  country: string;
  region_code: string | null;
  account_type: "prospect" | "customer" | "partner" | "other";
  status: "active" | "inactive";
  payment_terms_days: number | null;
  credit_limit: string | null;
  description: string | null;
  price_list_id: string | null;
  owner_member_id: string;
  archived_at: string | null;
  created_at: string;
  contact_count?: number;
  open_deal_count?: number;
  tags: string[];
  addresses?: Address[];
}
export type TaxStatus = "registered" | "unregistered" | "consumer";

export interface Address {
  id: string;
  kind: "billing" | "shipping" | "other";
  line1: string;
  line2: string | null;
  city: string;
  region_code: string | null;
  region_name: string | null;
  postal_code: string | null;
  country: string;
  is_default: boolean;
}

export interface Contact {
  id: string;
  company_id: string | null;
  company_name: string | null;
  first_name: string;
  last_name: string | null;
  email: string | null;
  phone: string | null;
  job_title: string | null;
  department: string | null;
  is_primary: boolean;
  owner_member_id: string;
  created_at: string;
  tags: string[];
}

export interface Stage {
  id: string;
  name: string;
  position: number;
  probability: string;
  kind: "open" | "won" | "lost";
}
export interface Pipeline {
  id: string;
  name: string;
  is_default: boolean;
  stages: Stage[];
}

export interface Deal {
  id: string;
  number: string;
  name: string;
  company_id: string;
  company_name: string;
  primary_contact_id: string | null;
  primary_contact_name: string | null;
  pipeline_id: string;
  stage_id: string;
  stage_name: string;
  stage_kind: Stage["kind"];
  probability: string;
  status: "open" | "won" | "lost";
  value: string;
  currency: string;
  expected_close_date: string | null;
  source: string | null;
  description: string | null;
  competitor: string | null;
  lost_reason: string | null;
  won_at: string | null;
  lost_at: string | null;
  lead_id: string | null;
  owner_member_id: string;
  stage_entered_at: string;
  created_at: string;
  tags: string[];
}

export interface Activity {
  id: string;
  type: "task" | "call" | "meeting" | "follow_up" | "note";
  title: string;
  description: string | null;
  due_at: string | null;
  priority: "low" | "normal" | "high";
  status: "open" | "completed" | "cancelled";
  outcome: string | null;
  completed_at: string | null;
  assigned_member_id: string;
  assigned_name: string | null;
  lead_id: string | null;
  contact_id: string | null;
  company_id: string | null;
  deal_id: string | null;
  lead_label: string | null;
  contact_label: string | null;
  company_label: string | null;
  deal_label: string | null;
  created_at: string;
}

export interface Member {
  id: string;
  name: string;
  email: string;
  status: string;
}

export const LEAD_STATUS: Record<LeadStatus, { label: string; tone: Tone }> = {
  new: { label: "New", tone: "info" },
  contacted: { label: "Contacted", tone: "accent" },
  qualified: { label: "Qualified", tone: "success" },
  unqualified: { label: "Unqualified", tone: "neutral" },
  converted: { label: "Converted", tone: "success" },
  lost: { label: "Lost", tone: "danger" },
};

export const DEAL_STATUS: Record<Deal["status"], { label: string; tone: Tone }> = {
  open: { label: "Open", tone: "info" },
  won: { label: "Won", tone: "success" },
  lost: { label: "Lost", tone: "danger" },
};

export const TAX_STATUSES: { value: TaxStatus; label: string }[] = (
  ["registered", "unregistered", "consumer"] as const
).map((value) => ({ value, label: t(`taxStatus.${value}`) }));

export const COMPANY_SIZES = ["1-10", "11-50", "51-200", "201-500", "501-1000", "1000+"];

export const ACTIVITY_TYPES: { value: Activity["type"]; label: string }[] = [
  { value: "task", label: "Task" },
  { value: "call", label: "Call" },
  { value: "meeting", label: "Meeting" },
  { value: "follow_up", label: "Follow-up" },
  { value: "note", label: "Note" },
];

/** Region name from the country pack (state, emirate, county); falls back to the code. */
export function regionLabel(
  country: string | null | undefined,
  code: string | null | undefined,
): string | null {
  if (!code) return null;
  return regionName(country ?? "IN", code) ?? code;
}

/** Country name from its ISO code. */
export const countryName = (code: string | null | undefined) =>
  code ? (COUNTRIES.find((c) => c.code === code)?.name ?? code) : null;

/** For create: leave out empty fields entirely. */
export function dropEmpty<T extends Record<string, unknown>>(form: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(form).filter(([, v]) => v !== "" && v !== undefined),
  ) as Partial<T>;
}

/** For edit: an emptied field is sent as null so the API clears it. */
export function nullEmpty<T extends Record<string, unknown>>(form: T): Partial<T> {
  return Object.fromEntries(Object.entries(form).map(([k, v]) => [k, v === "" ? null : v])) as Partial<T>;
}

export const RECORD_PATH: Record<string, string> = {
  lead: "/leads",
  company: "/companies",
  contact: "/contacts",
  deal: "/deals",
};
