import type { InvoiceEffectiveStatus, PaymentMethod } from "./billing";
import type { DocTotals, QuotationStatus } from "./sales";

/** Customer portal (ADR-0009): shapes of the /portal API. */
export interface PortalMe {
  organization: string;
  locale: string;
  company_name: string;
  company_legal_name: string | null;
  first_name: string;
  last_name: string | null;
  email: string;
  phone: string | null;
  job_title: string | null;
  editable_fields: string[];
}

export interface PortalOverview {
  today: string;
  balances: {
    currency: string;
    outstanding: string;
    overdue: string;
    open_invoices: number;
    overdue_invoices: number;
  }[];
  quotations_awaiting_answer: number;
}

export interface PortalInvoiceRow {
  id: string;
  number: string;
  issue_date: string;
  due_date: string;
  currency: string;
  grand_total: string;
  amount_paid: string;
  credits_applied: string;
  balance_due: string;
  status: InvoiceEffectiveStatus;
}

export interface PortalInvoice extends DocTotals {
  organization: string;
  number: string;
  status: InvoiceEffectiveStatus;
  issue_date: string;
  due_date: string;
  reverse_charge: boolean;
  amount_paid: string;
  credits_applied: string;
  balance_due: string;
  payment_instructions: string | null;
  payments: { payment_date: string; method: PaymentMethod; amount: string }[];
  credits: { number: string; applied_on: string; amount: string }[];
}

export interface PortalQuotationRow {
  id: string;
  number: string;
  version: number;
  issue_date: string;
  valid_until: string;
  currency: string;
  grand_total: string;
  status: QuotationStatus;
  decided_at: string | null;
}

export interface PortalQuotation extends DocTotals {
  organization: string;
  number: string;
  status: QuotationStatus;
  version: number;
  issue_date: string;
  valid_until: string;
  decided_at: string | null;
  decided_by_name: string | null;
  rejection_reason: string | null;
  can_respond: boolean;
}

export interface PortalPayment {
  id: string;
  number: string;
  payment_date: string;
  amount: string;
  currency: string;
  method: PaymentMethod;
  reference: string | null;
  unallocated: string;
  amount_refunded: string;
  online: boolean;
  applied_to: { invoice_id: string; invoice_number: string; amount: string }[];
}

export interface PortalCreditNote {
  id: string;
  number: string;
  issue_date: string;
  currency: string;
  grand_total: string;
  amount_applied: string;
  amount_refunded: string;
  invoice_number: string | null;
}

export interface PortalStatement {
  from: string;
  to: string;
  currency: string;
  currencies: string[];
  opening_balance: string;
  total_debits: string;
  total_credits: string;
  closing_balance: string;
  outstanding_invoices: string;
  unapplied_credits: string;
  entries: {
    date: string;
    type: string;
    reference: string | null;
    description: string;
    debit: string;
    credit: string;
    balance: string;
  }[];
}

/** Staff side: a contact's portal access. */
export interface PortalAccess {
  id: string;
  company_id: string;
  contact_id: string;
  status: "active" | "revoked";
  invited_at: string;
  last_invited_at: string;
  last_sign_in_at: string | null;
  revoked_at: string | null;
  first_name: string;
  last_name: string | null;
  email: string;
  invited_by_name: string | null;
}
