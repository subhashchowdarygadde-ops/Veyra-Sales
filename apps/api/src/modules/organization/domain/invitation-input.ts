/**
 * Turning what an administrator pastes or uploads into invitation rows. Pure functions, no I/O.
 *
 * Accepted input:
 *  - pasted text: addresses separated by commas, semicolons, spaces or new lines, optionally in
 *    "Full Name <name@company.com>" form (what mail clients copy);
 *  - CSV: a header row naming the columns (email is required; name, first name, last name and role
 *    are optional, in any order). Without a recognisable header, the first column holding an
 *    address is the email and the cell before it, if any, the name.
 */
import { parseCsv } from "../../../shared/csv.js";

export interface RawInvitee {
  /** 1-based position in the input, for messages like "Row 4". */
  row: number;
  email: string;
  name: string | null;
  /** Role as written in a CSV "role" column (matched to a role name later). */
  role: string | null;
}

/** Practical email check (RFC 5322 is far looser; this matches what mail providers accept). */
const EMAIL =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

export function isValidEmail(email: string): boolean {
  if (email.length > 254 || !EMAIL.test(email)) return false;
  const [local, domain] = email.split("@") as [string, string];
  return (
    local.length <= 64 &&
    !local.startsWith(".") &&
    !local.endsWith(".") &&
    !local.includes("..") &&
    /\.[a-z]{2,}$/i.test(domain)
  );
}

export const normalizeEmail = (email: string) =>
  email
    .trim()
    .replace(/^mailto:/i, "")
    .toLowerCase();

/**
 * Addresses that usually belong to a group or a shared inbox rather than one person
 * (sales-team@, info@, accounts@). VEYRA Sales still invites them as one identity, but warns: every
 * employee should have their own verified address and login.
 */
const SHARED_WORDS = [
  "all",
  "accounts",
  "admin",
  "billing",
  "contact",
  "enquiries",
  "enquiry",
  "everyone",
  "finance",
  "group",
  "hello",
  "help",
  "hr",
  "info",
  "list",
  "mail",
  "marketing",
  "noreply",
  "no-reply",
  "office",
  "sales",
  "staff",
  "support",
  "team",
  "teams",
];
export function isSharedMailbox(email: string): boolean {
  const local = email.split("@")[0]!.toLowerCase();
  if (SHARED_WORDS.includes(local)) return true;
  const parts = local.split(/[._+-]+/).filter(Boolean);
  // sales-team@, team.sales@, all-staff@, india-sales-team@
  return (
    parts.length > 1 &&
    parts.some((p) => ["team", "teams", "all", "staff", "group", "everyone", "dl", "list"].includes(p))
  );
}

/** Pasted text -> invitees, in order. Blank pieces are dropped. */
export function parsePastedEmails(text: string): RawInvitee[] {
  // "Quoted, Name" <address>, Full Name <address> (names never contain @ or separators), or a bare token.
  const token = /(?:"([^"]*)"\s*<([^<>\s]+)>)|(?:([^"<>,;\n@]*?)\s*<([^<>\s]+)>)|([^\s,;<>]+)/g;
  const out: RawInvitee[] = [];
  for (const m of text.matchAll(token)) {
    const email = m[2] ?? m[4] ?? m[5] ?? "";
    if (!email.trim()) continue;
    const name = (m[1] ?? m[3])?.trim() || null;
    out.push({ row: out.length + 1, email: normalizeEmail(email), name, role: null });
  }
  return out;
}

const HEADER: Record<string, "email" | "name" | "first" | "last" | "role"> = {
  email: "email",
  "e-mail": "email",
  "email address": "email",
  "work email": "email",
  mail: "email",
  name: "name",
  "full name": "name",
  "employee name": "name",
  "first name": "first",
  firstname: "first",
  "given name": "first",
  "last name": "last",
  lastname: "last",
  surname: "last",
  "family name": "last",
  role: "role",
  "role name": "role",
  "access role": "role",
};

/** CSV text -> invitees. Rows are numbered as in the file (row 1 is the header when there is one). */
export function parseInvitationCsv(csv: string): RawInvitee[] {
  const rows = parseCsv(csv).filter((r) => r.some((c) => c.trim() !== ""));
  if (!rows.length) return [];
  const header = rows[0]!.map((c) => HEADER[c.trim().toLowerCase()]);
  const out: RawInvitee[] = [];
  if (header.includes("email")) {
    const col = (k: string) => header.indexOf(k as never);
    const [ce, cn, cf, cl, cr] = ["email", "name", "first", "last", "role"].map(col) as number[];
    rows.slice(1).forEach((r, i) => {
      const cell = (c: number) => (c >= 0 ? (r[c] ?? "").trim() : "");
      const name = cell(cn!) || [cell(cf!), cell(cl!)].filter(Boolean).join(" ");
      out.push({
        row: i + 2,
        email: normalizeEmail(cell(ce!)),
        name: name || null,
        role: cell(cr!) || null,
      });
    });
    return out;
  }
  rows.forEach((r, i) => {
    const at = r.findIndex((c) => c.includes("@"));
    if (at < 0) {
      out.push({ row: i + 1, email: normalizeEmail(r[0] ?? ""), name: null, role: null });
      return;
    }
    out.push({
      row: i + 1,
      email: normalizeEmail(r[at]!),
      name: at > 0 ? r[at - 1]!.trim() || null : (r[at + 1] ?? "").trim() || null,
      role: null,
    });
  });
  return out;
}
