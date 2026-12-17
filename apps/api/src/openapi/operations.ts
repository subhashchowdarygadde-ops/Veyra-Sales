/**
 * One line per API operation: its OpenAPI summary. The OpenAPI document (docs/api/openapi.json) is
 * built from the route schemas plus this table, and API-OAS-001 fails when a route has no entry here
 * or an entry no longer matches a route, so the published contract cannot silently fall behind.
 * Paths are relative to /api/v1 unless they start with /health.
 */
export const OPERATION_SUMMARIES: Record<string, string> = {
  "GET /health/live": "Liveness check: the process is up",
  "GET /health/ready": "Readiness check: the database answers",

  // Identity and organization
  "POST /auth/signup": "Create a user account and sign in",
  "POST /auth/login": "Sign in with email and password",
  "POST /auth/logout": "Sign out and end the session",
  "POST /auth/password": "Change the signed-in user's password; other sessions end",
  "POST /auth/password-reset/request": "Email a one-time password reset link (same answer for any address)",
  "POST /auth/password-reset": "Set a new password with a reset link; every session ends",
  "GET /me": "The signed-in user and their organizations",
  "GET /me/permissions": "Permissions and record scope of the signed-in member",
  "POST /organizations": "Create an organization; the caller becomes its owner",
  "POST /session/organization": "Switch the session's active organization",
  "GET /organization": "The active organization's profile and settings",
  "PATCH /organization": "Update the organization's profile and settings",
  "GET /tax-registrations": "List the organization's tax registrations",
  "POST /tax-registrations": "Add a tax registration (for example a GSTIN)",
  "POST /tax-registrations/{id}/make-default": "Make a tax registration the default",
  "GET /members": "List members",
  "GET /members/directory": "Search, filter and page through members (Users & Access)",
  "PATCH /members/{id}": "Change a member's roles, or deactivate or reactivate them",
  "GET /invitations": "List invitations with their status (open ones by default)",
  "POST /invitations": "Invite one person by email",
  "POST /invitations/preview": "Check a pasted list, CSV or rows of people before inviting them",
  "POST /invitations/bulk": "Invite many people at once, each with their own role and email",
  "POST /invitations/{id}/resend": "Send an open invitation again with a new link",
  "DELETE /invitations/{id}": "Revoke an invitation",
  "POST /invitations/inspect": "What an invitation link is for, before accepting it",
  "POST /invitations/accept": "Accept an invitation with its token",
  "GET /permissions": "List every permission",
  "GET /access/catalogue": "Modules, actions, record-access levels and role templates for the role editor",
  "GET /roles": "List roles with their permissions and how many people hold them",
  "GET /roles/{id}": "Get a role",
  "POST /roles": "Create a role",
  "PATCH /roles/{id}": "Change a role's name, description or permissions",
  "POST /roles/{id}/duplicate": "Copy a role as a new editable role",
  "POST /roles/{id}/deactivate": "Deactivate a role nobody holds",
  "POST /roles/{id}/reactivate": "Reactivate a role",
  "DELETE /roles/{id}": "Delete a role that was never used",
  "GET /teams": "List teams",
  "POST /teams": "Create a team",
  "PUT /teams/{id}/members": "Replace a team's members",
  "GET /audit-logs": "Search the audit log",

  // CRM
  "GET /companies": "List companies",
  "POST /companies": "Create a company",
  "GET /companies/{id}": "Get a company",
  "PATCH /companies/{id}": "Update a company",
  "GET /companies/{id}/overview": "A company's contacts, deals, documents and activity",
  "POST /companies/{id}/archive": "Archive a company",
  "POST /companies/{id}/restore": "Restore an archived company",
  "POST /companies/{id}/addresses": "Add an address to a company",
  "PATCH /addresses/{id}": "Update an address",
  "DELETE /addresses/{id}": "Delete an address",
  "GET /contacts": "List contacts",
  "POST /contacts": "Create a contact",
  "GET /contacts/{id}": "Get a contact",
  "PATCH /contacts/{id}": "Update a contact",
  "POST /contacts/{id}/archive": "Archive a contact",
  "POST /contacts/{id}/restore": "Restore an archived contact",
  "GET /leads": "List leads",
  "POST /leads": "Create a lead",
  "POST /leads/import": "Import leads from CSV, with a dry run by default",
  "GET /leads/{id}": "Get a lead",
  "PATCH /leads/{id}": "Update a lead, including its status and owner",
  "POST /leads/{id}/archive": "Archive a lead",
  "POST /leads/{id}/restore": "Restore an archived lead",
  "POST /leads/{id}/convert": "Convert a qualified lead into a company, contact and deal",
  "GET /pipelines": "List pipelines and their stages",
  "POST /pipelines": "Create a pipeline",
  "PATCH /pipelines/{id}": "Update a pipeline",
  "POST /pipelines/{id}/stages": "Add a stage to a pipeline",
  "PATCH /pipeline-stages/{id}": "Update a pipeline stage",
  "POST /pipeline-stages/{id}/archive": "Archive an empty pipeline stage",
  "GET /pipelines/{id}/board": "Deals of a pipeline grouped by stage",
  "GET /deals": "List deals",
  "POST /deals": "Create a deal",
  "GET /deals/{id}": "Get a deal",
  "PATCH /deals/{id}": "Update a deal, including its owner",
  "POST /deals/{id}/move": "Move a deal to another stage, winning or losing it",
  "GET /deals/{id}/history": "A deal's stage history",
  "POST /deals/{id}/archive": "Archive a deal",
  "POST /deals/{id}/restore": "Restore an archived deal",
  "GET /deals/{id}/items": "A deal's products",
  "PUT /deals/{id}/items": "Replace a deal's products",
  "GET /activities": "List activities",
  "POST /activities": "Create a task, call, meeting, follow-up or note",
  "GET /activities/summary": "Counts of the caller's overdue, today and upcoming activities",
  "GET /activities/{id}": "Get an activity",
  "PATCH /activities/{id}": "Update an activity",
  "POST /activities/{id}/complete": "Complete an activity",
  "POST /activities/{id}/reopen": "Reopen a completed or cancelled activity",
  "POST /activities/{id}/cancel": "Cancel an activity",
  "GET /tags": "List tags in use",
  "GET /exports/{entity}": "Export leads, contacts, companies or deals as CSV",

  // Catalogue
  "GET /products": "List products and services",
  "POST /products": "Create a product or service",
  "GET /products/{id}": "Get a product",
  "PATCH /products/{id}": "Update a product",
  "GET /products/{id}/price": "Resolve a product's price for a customer, price list and quantity",
  "GET /product-categories": "List product categories",
  "POST /product-categories": "Create a product category",
  "GET /tax-categories": "List tax categories and their rates",
  "POST /tax-categories": "Create a tax category",
  "POST /tax-categories/{id}/rates": "Add a dated rate to a tax category",
  "POST /tax-categories/{id}/archive": "Archive a tax category",
  "POST /tax-categories/{id}/restore": "Restore an archived tax category",
  "GET /sales-tax-rates": "List US sales tax rates by jurisdiction",
  "POST /sales-tax-rates": "Add a US sales tax rate",
  "POST /sales-tax-rates/{id}/make-default": "Make a sales tax rate the default",
  "GET /price-lists": "List price lists",
  "POST /price-lists": "Create a price list",
  "GET /price-lists/{id}": "Get a price list with its prices",
  "PATCH /price-lists/{id}": "Update a price list",
  "PUT /price-lists/{id}/items": "Replace a price list's prices",

  // Sales
  "GET /quotations": "List quotations",
  "POST /quotations": "Create a draft quotation",
  "POST /quotations/preview": "Calculate a quotation's totals without saving",
  "GET /quotations/{id}": "Get a quotation",
  "PATCH /quotations/{id}": "Update a draft quotation",
  "GET /quotations/{id}/versions/{version}": "Get a locked quotation version",
  "GET /quotations/{id}/history": "A quotation's version and decision history",
  "GET /quotations/{id}/pdf": "Download a quotation as PDF",
  "POST /quotations/{id}/send": "Lock and email a quotation to the customer",
  "POST /quotations/{id}/share-link": "Create a link the customer can open without signing in",
  "POST /quotations/{id}/revise": "Start a new draft version of a sent quotation",
  "POST /quotations/{id}/accept": "Record the customer's acceptance",
  "POST /quotations/{id}/reject": "Record the customer's rejection",
  "POST /quotations/{id}/cancel": "Cancel a quotation",
  "POST /quotations/{id}/sales-order": "Create a sales order from an accepted quotation",
  "POST /quotations/{id}/invoice": "Create a draft invoice from an accepted quotation",
  "GET /sales-orders": "List sales orders",
  "GET /sales-orders/{id}": "Get a sales order",
  "PATCH /sales-orders/{id}": "Update a sales order's delivery date, PO number and notes",
  "POST /sales-orders/{id}/status": "Move a sales order to another status",
  "POST /sales-orders/{id}/invoice": "Create a draft invoice from a sales order",
  "GET /settings/sales": "Quotation and sales order settings",
  "PATCH /settings/sales": "Update quotation and sales order settings",
  "GET /reports/sales": "Quotation and sales order summary",
  "GET /public/quotations/{token}": "Customer view of a shared quotation",
  "GET /public/quotations/{token}/pdf": "Customer download of a shared quotation",
  "POST /public/quotations/{token}/accept": "Customer accepts a shared quotation",
  "POST /public/quotations/{token}/reject": "Customer rejects a shared quotation",

  // Billing
  "GET /invoices": "List invoices",
  "POST /invoices": "Create a draft invoice",
  "POST /invoices/preview": "Calculate an invoice's totals without saving",
  "GET /invoices/{id}": "Get an invoice",
  "PATCH /invoices/{id}": "Update a draft invoice",
  "DELETE /invoices/{id}": "Delete a draft invoice",
  "GET /invoices/{id}/history": "An invoice's history",
  "GET /invoices/{id}/pdf": "Download an invoice as PDF",
  "POST /invoices/{id}/issue": "Issue a draft invoice: final number, locked content",
  "POST /invoices/{id}/send": "Email an issued invoice to the customer",
  "POST /invoices/{id}/share-link": "Create a link the customer can open without signing in",
  "POST /invoices/{id}/void": "Void an issued invoice with no payments",
  "POST /invoices/{id}/duplicate": "Copy an invoice into a new draft",
  "POST /invoices/{id}/remind": "Email a payment reminder",
  "GET /invoices/{id}/creditable": "Quantities and amounts still open for credit",
  "POST /invoices/{id}/credit-notes": "Create a draft credit note against an invoice",
  "POST /invoices/{id}/checkout-link": "Create an online payment link for an invoice",
  "GET /credit-notes": "List credit notes",
  "GET /credit-notes/{id}": "Get a credit note",
  "DELETE /credit-notes/{id}": "Delete a draft credit note",
  "GET /credit-notes/{id}/pdf": "Download a credit note as PDF",
  "POST /credit-notes/{id}/issue": "Issue a credit note",
  "POST /credit-notes/{id}/apply": "Apply a credit note's balance to invoices",
  "POST /credit-notes/{id}/refunds": "Record a refund paid out of a credit note",
  "POST /credit-notes/{id}/void": "Void an unused credit note",
  "GET /payments": "List payments",
  "POST /payments": "Record a payment received",
  "GET /payments/{id}": "Get a payment with its allocations",
  "GET /payments/{id}/receipt.pdf": "Download a payment receipt as PDF",
  "POST /payments/{id}/allocations": "Allocate a payment's unallocated amount to invoices",
  "POST /payments/{id}/reverse": "Reverse a payment (for example a bounced cheque)",
  "POST /payments/{id}/refunds": "Record a refund of unallocated money",
  "POST /payments/{id}/gateway-refund": "Refund an online payment through its provider",
  "GET /receivables/ageing": "Outstanding invoices grouped by days overdue",
  "GET /companies/{id}/statement": "A customer's account statement for a period",
  "GET /companies/{id}/billing-summary": "A customer's invoiced, paid and outstanding totals",
  "POST /receivables/reminders/run": "Send due payment reminders now",
  "GET /settings/billing": "Invoice, payment and reminder settings",
  "PATCH /settings/billing": "Update invoice, payment and reminder settings",
  "GET /public/invoices/{token}": "Customer view of a shared invoice",
  "GET /public/invoices/{token}/pdf": "Customer download of a shared invoice",

  // Online payments
  "GET /payment-gateways": "List connected payment providers (secrets are never returned)",
  "POST /payment-gateways": "Connect Stripe or Razorpay with the seller's own keys",
  "PATCH /payment-gateways/{id}": "Update or disable a payment provider connection",
  "POST /payment-gateways/{id}/test": "Check a provider connection's keys with the provider",
  "GET /online-payments": "List online payment attempts",
  "POST /online-payments/{id}/refresh": "Re-read an attempt's state from the provider",
  "POST /online-payments/{id}/resolve-review": "Resolve an attempt held for review",
  "GET /public/invoices/{token}/pay": "Payment options for a shared invoice",
  "POST /public/invoices/{token}/pay": "Start an online payment for a shared invoice",
  "GET /public/invoices/{token}/pay/{attempt}":
    "State of a customer's payment attempt, verified with the provider",
  "POST /webhooks/{provider}/{token}": "Signed payment provider webhook",

  // Recurring billing
  "GET /subscription-plans": "List subscription plans",
  "POST /subscription-plans": "Create a subscription plan",
  "PATCH /subscription-plans/{id}": "Update a subscription plan",
  "GET /subscriptions": "List subscriptions and recurring schedules",
  "POST /subscriptions": "Create a subscription or recurring schedule",
  "GET /subscriptions/{id}": "Get a subscription with its invoices",
  "PATCH /subscriptions/{id}": "Update a subscription's terms",
  "PUT /subscriptions/{id}/items": "Change a subscription's items, with proration",
  "POST /subscriptions/{id}/pause": "Pause a subscription",
  "POST /subscriptions/{id}/resume": "Resume a paused subscription",
  "POST /subscriptions/{id}/cancel": "Cancel a subscription now or at period end",
  "POST /subscriptions/{id}/undo-cancel": "Undo a cancellation scheduled for period end",
  "POST /subscriptions/{id}/bill-now": "Create the next invoice now",

  // Reports, dashboard, notifications, automation
  "GET /dashboard": "Role-aware dashboard figures and action lists",
  "GET /reports": "List the reports the caller may run",
  "GET /reports/{key}": "Run a report, as JSON or CSV",
  "GET /notifications": "The caller's notifications",
  "GET /notifications/unread-count": "Number of the caller's unread notifications",
  "POST /notifications/{id}/read": "Mark a notification read",
  "POST /notifications/read-all": "Mark all the caller's notifications read",
  "GET /automation/rules": "List automation rules and their settings",
  "PATCH /automation/rules/{key}": "Change an automation rule",
  "POST /automation/run": "Check the automation rules now",

  // Customer portal (staff side)
  "GET /companies/{id}/portal-access": "Portal access of a company's contacts",
  "POST /contacts/{id}/portal-access": "Give a contact portal access",
  "POST /portal-access/{id}/revoke": "Revoke a contact's portal access",

  // Customer portal (customer side)
  "POST /portal/sign-in/request": "Email a one-time sign-in link to a portal contact",
  "POST /portal/sign-in": "Sign in to the portal with the emailed link",
  "POST /portal/sign-out": "Sign out of the portal",
  "GET /portal/me": "The signed-in portal contact",
  "PATCH /portal/me": "Update the portal contact's own details",
  "GET /portal/overview": "Portal home: balances, open invoices and quotations",
  "GET /portal/invoices": "The customer's invoices",
  "GET /portal/invoices/{id}": "One of the customer's invoices",
  "GET /portal/invoices/{id}/pdf": "Download one of the customer's invoices",
  "POST /portal/invoices/{id}/pay": "Start an online payment for an invoice",
  "GET /portal/quotations": "The customer's quotations",
  "GET /portal/quotations/{id}": "One of the customer's quotations",
  "GET /portal/quotations/{id}/pdf": "Download one of the customer's quotations",
  "POST /portal/quotations/{id}/accept": "Accept a quotation",
  "POST /portal/quotations/{id}/reject": "Reject a quotation",
  "GET /portal/payments": "The customer's payments",
  "GET /portal/payments/{id}/receipt.pdf": "Download a payment receipt",
  "GET /portal/credit-notes": "The customer's credit notes",
  "GET /portal/credit-notes/{id}/pdf": "Download a credit note",
  "GET /portal/statement": "The customer's account statement",
};

export type Access = "staff" | "portal" | "public";

/**
 * Who may call an operation: a staff session, a portal session, or anyone (each public route has
 * its own check: a token, a signature or a rate limit). The request hooks use this to turn away an
 * unauthenticated call before its body is parsed or validated, and the OpenAPI document uses it for
 * each operation's security. Accepts OpenAPI ("{id}") and Fastify (":id") path styles.
 */
export function accessFor(method: string, path: string): Access {
  if (!path.startsWith("/api/v1/")) return "public"; // health checks, and the API explorer outside production
  const p = path.replace(/^\/api\/v1/, "");
  if (p === "/openapi.json") return "public";
  if (p.startsWith("/public/") || p.startsWith("/webhooks/")) return "public";
  if (
    [
      "POST /auth/signup",
      "POST /auth/login",
      "POST /auth/logout",
      "POST /auth/password-reset/request",
      "POST /auth/password-reset",
      "POST /invitations/accept",
      "POST /invitations/inspect",
    ].includes(`${method} ${p}`)
  )
    return "public"; // accepting an invitation can create the account

  if (p === "/portal/sign-in/request" || p === "/portal/sign-in" || p === "/portal/sign-out") return "public";
  if (p.startsWith("/portal/")) return "portal";
  return "staff";
}

export function operationKey(method: string, path: string): string {
  return `${method.toUpperCase()} ${path.replace(/^\/api\/v1/, "")}`;
}

/** Stable operationId, e.g. "POST /invoices/{id}/issue" becomes "postInvoicesByIdIssue". */
export function operationId(method: string, path: string): string {
  const words = path
    .replace(/^\/api\/v1/, "")
    .split("/")
    .filter(Boolean)
    .flatMap((seg) => {
      const param = /^\{(.+)\}$/.exec(seg);
      return (param ? `by_${param[1]}` : seg).split(/[-_.]/);
    });
  return method.toLowerCase() + words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join("");
}
