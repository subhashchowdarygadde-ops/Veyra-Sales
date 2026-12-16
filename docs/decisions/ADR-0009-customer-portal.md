# ADR-0009: Customer portal

Status: Accepted (16 Dec 2026), Phase 5d.

## Context

Spec Module M asks for a customer portal where a seller's customers can view and download invoices, accept or reject quotations, see payment status, pay online, download statements and receipts, see their billing history and update permitted contact details, with secure, expiring access. Since Phase 4 a customer can open a single invoice or quotation through an emailed link without signing in. The portal adds a signed-in view of everything for one customer.

The portal is part of VEYRA Sales. It has its own sign-in for the seller's customers and does not use, or prepare for, a shared login with any other application.

## Decisions

1. **Who gets access.** A seller gives access to a **contact** of a customer company (`POST /contacts/{id}/portal-access`). The contact must have an email address. Giving or ending access needs `contact:write`, `receivable:read` and visibility of the company, so a read-only viewer or a sales rep without receivables cannot open a customer's whole billing to someone. One active access per contact (unique index). Ending access (`revoke`) is final for that row; inviting again creates a new one, so the history stays readable.

2. **Passwordless sign-in by one-time link.** No password is ever set or stored for a customer. Giving access emails an **invitation link** (valid 7 days). Afterwards the customer enters their email on `/portal/sign-in` and receives a **sign-in link** (valid 15 minutes). Every link:
   - is a 32-byte random token of which only the SHA-256 hash is stored;
   - can be used once (`used_at` is set once, enforced by a trigger);
   - stops working if the access is revoked or the contact is archived or loses its email address.

   The request for a link always answers `202` with the same body, whether or not the address has access, so it cannot be used to discover customers. At most 3 sign-in links per access are sent in 15 minutes; further requests are dropped silently. The public endpoints also have the per-IP sign-in rate limit.

   The link page asks the customer to click **Continue** before the link is used, so that email security scanners that open links do not use it up.

3. **Separate portal sessions.** Signing in creates a row in `portal_sessions` and sets:
   - `veyra_portal`: signed, `HttpOnly`, `SameSite=Lax`, `Secure` in production, with **path `/api/v1/portal`**, so the browser sends it only to the portal API;
   - `veyra_portal_csrf`: a readable double-submit value, echoed in `X-CSRF-Token` on every state-changing portal request.

   A session ends after **12 hours**, after **60 minutes without use**, on sign-out, or at once when the access is revoked. Staff authentication is skipped for every `/api/v1/portal/*` request, and the portal session is never consulted outside it, so a staff session cannot act through the portal and a portal session cannot reach the staff API (tested both ways).

4. **Tenant and customer isolation.** Lookups that start without an organization (email, link hash, session hash) go through three `SECURITY DEFINER` functions that return only the organization and access ids. Everything after runs with row-level security for that organization, and every portal query is filtered to the signed-in contact's **company**. A document of another customer, a draft or a void document answers 404. The billing and sales services expose `portal*` methods that take the company id and check it themselves, inside the portal's transaction.

5. **What the customer sees and does.**
   - Overview: outstanding and overdue amounts per currency, open invoices, quotations waiting for an answer.
   - Invoices (issued, partly paid, paid; never drafts or void), with the same customer view and PDF as the invoice link.
   - Quotations that were sent (sent, accepted, rejected, expired, cancelled); **accept or reject** in the contact's own name. The decision is recorded with channel `portal` (new value of `quotations.decision_channel`), the contact's name, the audit actor `portal_customer`, IP address and user agent, and the same outbox event as other decisions.
   - Payments received, with a **receipt PDF** (new; staff can print it too from `GET /payments/{id}/receipt.pdf`). Reversed payments are not shown.
   - Issued credit notes with their PDF.
   - The **statement of account** for any date range and currency, as JSON or PDF, built by the same code as the staff statement.
   - **My details**: the contact may change their first and last name, phone (validated and normalised like staff edits) and job title. Email and company details stay with the seller. Changes are audited as `contact.updated_by_customer`.

6. **Paying online.** "Pay online" creates a fresh invoice customer link and opens the existing pay page. A payment is recorded only from the gateway's verified state (ADR-0007), never because the customer started or returned from a payment. Starting to pay is audited.

7. **Audit.** `portal.access_granted`, `portal.invitation_resent`, `portal.access_revoked` (with the number of sessions ended), `portal.signed_in`, `portal.signed_out`, `invoice.portal_pay_link_created`, `quotation.accepted|rejected` and `contact.updated_by_customer`. Portal actions use actor type `portal_customer`.

## Not included

- Customer-side downloads of every document in one archive, and in-portal messaging.
- Several contacts sharing one sign-in, or a customer seeing more than one company. A person who is a contact at two sellers gets a link from each.
- Subscriptions are not listed in the portal yet; their invoices are.
- Email delivery uses the existing outgoing email queue and SMTP worker. Without a configured email provider nobody can sign in to the portal (see DEPLOYMENT).

## Consequences

The portal reuses the invoice, quotation, receipt and statement code paths, so a customer sees the same figures as the seller. Security rests on link and session token secrecy, short lifetimes and the access check on every request; there is no password to leak or reset.
