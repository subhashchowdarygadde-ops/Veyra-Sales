import type { Clock } from "../../../shared/clock.js";
import { diff, writeAudit } from "../../../shared/audit.js";
import { withTenant, type Db, type Tx } from "../../../shared/db.js";
import { notFound, validation } from "../../../shared/errors.js";
import {
  amountIn,
  loadBillingSettings,
  type CreditNoteService,
  type InvoiceService,
  type PaymentService,
  type ReceivablesService,
} from "../../billing/index.js";
import { phoneOrThrow } from "../../crm/index.js";
import { orgToday } from "../../catalogue/index.js";
import type { QuotationService } from "../../sales/index.js";
import { portalContext, type PortalClient, type PortalPrincipal } from "./portal-auth-service.js";

/**
 * What a signed-in portal customer can see and do (ADR-0009). Every query runs with row-level
 * security for the customer's organization and is filtered to the customer's company. Drafts and
 * void documents are never shown. A document of another customer answers 404.
 */
export interface PortalDeps {
  invoices: InvoiceService;
  quotations: QuotationService;
  payments: PaymentService;
  creditNotes: CreditNoteService;
  receivables: ReceivablesService;
}

/** Contact fields the customer may change; everything else is the seller's. */
export interface ProfilePatch {
  first_name?: string;
  last_name?: string | null;
  phone?: string | null;
  job_title?: string | null;
}

const PAGE = 100;

export class PortalService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly deps: PortalDeps,
  ) {}

  private run<T>(p: PortalPrincipal, fn: (tx: Tx) => Promise<T>) {
    return withTenant(this.db, p.orgId, fn);
  }

  async me(p: PortalPrincipal) {
    return this.run(p, async (tx) => {
      const { rows } = await tx.query(
        `SELECT o.display_name AS organization, o.locale, co.name AS company_name, co.legal_name AS company_legal_name,
                c.first_name, c.last_name, c.email, c.phone, c.job_title
           FROM contacts c JOIN companies co ON co.id = c.company_id JOIN organizations o ON o.id = c.organization_id
          WHERE c.id = $1`,
        [p.contactId],
      );
      return { ...rows[0], editable_fields: ["first_name", "last_name", "phone", "job_title"] };
    });
  }

  /** Balances per currency, overdue invoices and quotations waiting for an answer. */
  async overview(p: PortalPrincipal) {
    return this.run(p, async (tx) => {
      const today = await orgToday(tx, this.clock.now());
      const { rows: balances } = await tx.query(
        `SELECT currency,
                coalesce(sum(balance_due) FILTER (WHERE status IN ('issued','partially_paid')), 0)::text AS outstanding,
                coalesce(sum(balance_due) FILTER (WHERE status IN ('issued','partially_paid') AND due_date < $2::date), 0)::text AS overdue,
                count(*) FILTER (WHERE status IN ('issued','partially_paid') AND balance_due > 0)::int AS open_invoices,
                count(*) FILTER (WHERE status IN ('issued','partially_paid') AND balance_due > 0 AND due_date < $2::date)::int AS overdue_invoices
           FROM invoices WHERE company_id = $1 AND status NOT IN ('draft','void') GROUP BY currency ORDER BY currency`,
        [p.companyId, today],
      );
      const { rows: q } = await tx.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM quotations q JOIN quotation_versions v ON v.id = q.current_version_id
          WHERE q.company_id = $1 AND q.status = 'sent' AND v.valid_until >= $2::date`,
        [p.companyId, today],
      );
      return {
        today,
        balances: balances.map((b) => ({
          ...b,
          outstanding: amountIn(b.outstanding, b.currency),
          overdue: amountIn(b.overdue, b.currency),
        })),
        quotations_awaiting_answer: q[0]!.n,
      };
    });
  }

  // ------------------------------------------------------------------ invoices
  async invoices(p: PortalPrincipal, query: { status?: "open" | "paid" | "all" }) {
    return this.run(p, async (tx) => {
      const today = await orgToday(tx, this.clock.now());
      const filter =
        query.status === "open"
          ? "AND status IN ('issued','partially_paid') AND balance_due > 0"
          : query.status === "paid"
            ? "AND status = 'paid'"
            : "";
      const { rows } = await tx.query(
        `SELECT id, number, issue_date, due_date, currency, grand_total::text, amount_paid::text,
                credits_applied::text, balance_due::text,
                CASE WHEN status IN ('issued','partially_paid') AND due_date < $2::date AND balance_due > 0
                     THEN 'overdue' ELSE status END AS status
           FROM invoices WHERE company_id = $1 AND status NOT IN ('draft','void') ${filter}
          ORDER BY issue_date DESC, number DESC LIMIT ${PAGE}`,
        [p.companyId, today],
      );
      return rows;
    });
  }

  invoice(p: PortalPrincipal, id: string) {
    return this.run(p, (tx) => this.deps.invoices.portalView(tx, p.orgId, p.companyId, id));
  }

  invoicePdf(p: PortalPrincipal, id: string) {
    return this.run(p, (tx) => this.deps.invoices.portalPdfData(tx, p.orgId, p.companyId, id));
  }

  /** A customer link to pay the invoice online; the payment is recorded only from the gateway. */
  async payLink(p: PortalPrincipal, id: string, client: PortalClient) {
    return this.run(p, async (tx) => {
      const link = await this.deps.invoices.portalPayLink(tx, p.orgId, p.companyId, id);
      await writeAudit(tx, portalContext(p, client), {
        action: "invoice.portal_pay_link_created",
        entityType: "invoice",
        entityId: id,
        changes: { access_id: p.accessId },
      });
      return link;
    });
  }

  // ------------------------------------------------------------------ quotations
  async quotations(p: PortalPrincipal) {
    return this.run(p, async (tx) => {
      const today = await orgToday(tx, this.clock.now());
      const { rows } = await tx.query(
        `SELECT q.id, q.number, v.version, v.issue_date, v.valid_until, v.currency, v.grand_total::text,
                CASE WHEN q.status = 'sent' AND v.valid_until < $2::date THEN 'expired' ELSE q.status END AS status,
                q.decided_at
           FROM quotations q JOIN quotation_versions v ON v.id = q.current_version_id
          WHERE q.company_id = $1 AND q.status <> 'draft'
          ORDER BY v.issue_date DESC, q.number DESC LIMIT ${PAGE}`,
        [p.companyId, today],
      );
      return rows;
    });
  }

  quotation(p: PortalPrincipal, id: string) {
    return this.run(p, (tx) => this.deps.quotations.portalView(tx, p.orgId, p.companyId, id));
  }

  quotationPdf(p: PortalPrincipal, id: string) {
    return this.run(p, (tx) => this.deps.quotations.portalPdfData(tx, p.companyId, id));
  }

  decide(
    p: PortalPrincipal,
    id: string,
    decision: "accepted" | "rejected",
    input: { reason?: string | null; note?: string | null },
    client: PortalClient,
  ) {
    return this.run(p, (tx) =>
      this.deps.quotations.portalDecision(
        tx,
        p.orgId,
        p.companyId,
        id,
        decision,
        { name: p.contactName, reason: input.reason, note: input.note },
        client,
      ),
    );
  }

  // ------------------------------------------------------------------ payments, receipts, credit notes
  async payments(p: PortalPrincipal) {
    return this.run(p, async (tx) => {
      const { rows } = await tx.query(
        `SELECT p.id, p.number, p.payment_date, p.amount::text, p.currency, p.method, p.reference,
                p.unallocated::text, p.amount_refunded::text, (p.gateway_id IS NOT NULL) AS online,
                coalesce((SELECT json_agg(json_build_object('invoice_id', i.id, 'invoice_number', i.number, 'amount', a.amount::text)
                                          ORDER BY a.created_at)
                            FROM payment_allocations a JOIN invoices i ON i.id = a.invoice_id
                           WHERE a.payment_id = p.id AND a.reversed_at IS NULL), '[]') AS applied_to
           FROM payments p WHERE p.company_id = $1 AND p.status = 'completed'
          ORDER BY p.payment_date DESC, p.number DESC LIMIT ${PAGE}`,
        [p.companyId],
      );
      return rows;
    });
  }

  receipt(p: PortalPrincipal, id: string) {
    return this.run(p, (tx) => this.deps.payments.portalReceiptData(tx, p.orgId, p.companyId, id));
  }

  async creditNotes(p: PortalPrincipal) {
    return this.run(p, async (tx) => {
      const { rows } = await tx.query(
        `SELECT cn.id, cn.number, cn.issue_date, cn.currency, cn.grand_total::text, cn.amount_applied::text,
                cn.amount_refunded::text, i.number AS invoice_number
           FROM credit_notes cn LEFT JOIN invoices i ON i.id = cn.invoice_id
          WHERE cn.company_id = $1 AND cn.status = 'issued'
          ORDER BY cn.issue_date DESC, cn.number DESC LIMIT ${PAGE}`,
        [p.companyId],
      );
      return rows;
    });
  }

  creditNotePdf(p: PortalPrincipal, id: string) {
    return this.run(p, (tx) => this.deps.creditNotes.portalPdfData(tx, p.orgId, p.companyId, id));
  }

  // ------------------------------------------------------------------ statement
  async statement(p: PortalPrincipal, query: { from?: string; to?: string; currency?: string }) {
    return this.run(p, async (tx) => {
      const data = await this.deps.receivables.portalStatement(tx, p.companyId, query);
      return { data, settings: await loadBillingSettings(tx, p.orgId) };
    });
  }

  // ------------------------------------------------------------------ contact details
  async updateProfile(p: PortalPrincipal, patch: ProfilePatch, client: PortalClient) {
    return this.run(p, async (tx) => {
      const { rows } = await tx.query<Record<string, unknown>>(
        "SELECT first_name, last_name, phone, job_title FROM contacts WHERE id = $1 FOR UPDATE",
        [p.contactId],
      );
      if (!rows[0]) throw notFound("Contact");
      if (patch.first_name !== undefined && !patch.first_name.trim())
        throw validation("Enter your first name", [
          { field: "first_name", code: "required", message: "Enter your first name" },
        ]);
      const clean: ProfilePatch = { ...patch };
      if (clean.phone) {
        const { rows: co } = await tx.query<{ country: string }>(
          "SELECT co.country FROM contacts c JOIN companies co ON co.id = c.company_id WHERE c.id = $1",
          [p.contactId],
        );
        clean.phone = phoneOrThrow(clean.phone, co[0]!.country, "phone") ?? null;
      }
      const changes = diff(rows[0], clean as Record<string, unknown>);
      if (Object.keys(changes).length) {
        const keys = Object.keys(changes);
        await tx.query(
          `UPDATE contacts SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(", ")} WHERE id = $1`,
          [p.contactId, ...keys.map((k) => clean[k as keyof ProfilePatch] ?? null)],
        );
        await writeAudit(tx, portalContext(p, client), {
          action: "contact.updated_by_customer",
          entityType: "contact",
          entityId: p.contactId,
          changes,
        });
      }
      return undefined;
    }).then(() => this.me(p));
  }
}
