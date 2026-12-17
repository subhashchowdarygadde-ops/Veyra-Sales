# Access control: roles, permissions, record access and invitations

VEYRA Sales only. Last updated: 17 Dec 2026. Decision record: [ADR-0015](../decisions/ADR-0015-organization-managed-access.md).

This page explains how an organization controls who can use VEYRA Sales and what each person can do. It covers the screens, the rules the server applies, the tables behind them and the tests that prove them. Nothing here depends on VEYRA Desk or on the VEYRA Business Hub.

## 1. The model in one picture

```
users (global identity: email, password, last sign-in)
  └── organization_members (one per user per organization: status active/inactive)
        └── member_roles ──► roles (per organization: name, description, status, template_key, is_system)
                                └── role_permissions ──► permissions (catalogue: resource:action, scoped?)
                                        scope: own | team | all (scoped permissions only)
invitations (per organization: email, role, hashed token, expiry, status, batch, send count)
```

- **Identity is separate from membership.** A person has one `users` row and one password, whatever number of organizations they belong to. Each organization gives them a membership and a role. Leaving one organization or changing a role in it never touches the others.
- **Roles belong to the organization.** Every organization gets starter roles at onboarding, then creates, edits, duplicates and deactivates its own. No screen or service checks a role by name; everything checks permissions.
- **Permissions are fixed by the app**, because each one is enforced by code. Roles are combinations of them that the organization chooses.

## 2. What users see (no codes, no jargon)

Permission codes never appear in the interface. The screens use the **permission catalogue** (`apps/api/src/modules/organization/domain/permission-catalogue.ts`), which groups the codes into 15 modules (the 14 requested plus Sales Orders, which already existed) with plain-language actions:

| Module | Actions offered |
|---|---|
| Dashboard | View dashboard |
| Leads | View; Create and edit; Convert; Assign to others; Archive and delete; Import from a spreadsheet; Export customer data |
| Contacts | View; Create and edit; Assign to others |
| Companies / Accounts | View; Create and edit; Assign to others |
| Deals / Opportunities | View; Create and edit; Assign to others |
| Sales Pipeline | Configure pipelines and stages |
| Tasks and Activities | View; Create and edit; Assign to others |
| Products and Services | View products, services and price lists; Create and edit them; See cost prices and margins; Manage tax categories and rates |
| Quotations | View; Create and edit drafts; Send quotations and record responses (approve); Assign to others |
| Sales Orders | View; Create and edit |
| Invoices | View invoices and subscriptions; Create and edit drafts; Approve and issue invoices; Void issued invoices; Assign to others; View credit and debit notes; Create and issue credit and debit notes |
| Payments | View; Record; Reverse payments and record refunds; View receivables and statements |
| Reports and Analytics | View reports; Download reports |
| Settings | View organization settings; Change organization settings; Manage billing settings and payment gateways; Manage API keys and webhooks; View the audit log |
| User Management | View users and teams; Invite users; Change roles and deactivate users; Manage teams; View roles and permissions; Create and edit roles |

Each action has a one-line explanation, a list of the codes it grants (never shown), the actions it needs (for example "Create and edit" needs "View", and these are added automatically), and a **sensitive** flag for actions such as deleting, voiding, reversing payments, seeing cost prices, managing users or roles, and exporting. Only the actions that make sense for a module are offered.

**Record access** is chosen per module (or per action, under "More options") with three choices:

| Shown as | Stored as | Meaning |
|---|---|---|
| Only their records | `own` | Records assigned to the person |
| Their team's records | `team` | Records assigned to anyone in the person's teams |
| All records | `all` | Every record in the organization |

### Screens

- **Settings → Roles & Permissions** (`/settings/roles`): role cards with description, number of users, open invitations, status and a short access summary. Tabs for active and inactive roles, search, and actions to create, edit, duplicate, deactivate, reactivate and delete.
- **Role editor** (`/settings/roles/new`, `/settings/roles/{id}`): a five-step guided editor: 1 Name and description (or start from a template), 2 Modules, 3 Actions (with select all, search and explanations), 4 Record access, 5 Review (plain summary; sensitive additions and wider record access are listed, and the admin must tick "I understand and want to give this access" before saving). Owner and Administrator open read-only.
- **Settings → Users & Access** (`/settings/members`): two tabs.
  - *Active users*: name, email, role, status, date added, last sign-in, search, role and status filters, paging, change role, deactivate and reactivate, each with a confirmation.
  - *Pending invitations*: email, role, invited by, sent, expiry, status (pending, expired, accepted, revoked), resend and revoke, with a status filter and search.
- **Invite people** dialog: enter emails one by one, paste a list (commas, semicolons, new lines, `Name <email>`), or upload a CSV (`email`, optional `name`, optional `role`). A review table checks every row before anything is sent, lets the admin pick a role per person, remove rows, add a personal note, and choose whether to resend to people who already have an open invitation.
- **Invitation page** (`/invite/{token}`): shows the organization, role and inviter. A new person sets their name and password once; a person who already has a VEYRA Sales account signs in and joins; expired, revoked, used and wrong-account cases each get their own explanation.

## 3. Rules the server enforces

All checks run in the API, inside the request's database transaction, whatever the client sends. The frontend hides what a person cannot do (from `GET /me/permissions`), but that is only for comfort.

1. **Permission check on every request.** Services call `loadGrants(tx, memberId).require("<resource>:<action>")`. Grants are read fresh from the database on every request, joined only through **active** roles of an **active** member, so a role edit, role change, role deactivation or member deactivation applies on the person's next request. There is no permission cache to expire.
2. **Record scope.** For scoped permissions, `visibleOwnerIds(tx, memberId, scope)` turns own, team or all into the set of owners whose records may be read or changed. Screens never contain access rules.
3. **Assigning records.** Assigning a lead, contact, company, deal, activity, quotation or invoice to someone else needs the matching `<entity>:assign` permission, and the new owner must be inside that permission's scope. Assigning to yourself needs only the write permission (`assertAssignableOwner` in `crm/application/common.ts`).
4. **No escalation.** A person who is not an Owner can only grant, in a role they create or edit, access they hold themselves with at least the same record scope. They can only assign a role to someone if the role is active and within their own access, and they cannot change a person whose current access is wider than theirs. Nobody but an Owner can change their own role. Owner can only be given by an Owner (`assertWithinOwnAccess`, `assignableRole` in `authorization.ts`).
5. **Locked roles.** Owner and Administrator (`is_system = true`) cannot be edited, deactivated or deleted. Every other role, including the starter ones, can be edited in place.
6. **Roles in use.** A role that has members cannot be deactivated or deleted. A role with any invitation history cannot be deleted (deactivate it instead), so past invitations keep a valid role.
7. **Last owner.** The last active Owner cannot be deactivated or lose the Owner role.
8. **Tenant isolation.** Every table here has forced row-level security on `app.org_id`. An id from another organization answers 404, never 403. Role names are unique per organization, compared without case.
9. **Plain 403s.** A refusal says which action is missing in words ("Your role doesn't allow this (Invoices: Approve (issue and void)). Ask an administrator if you need it."), with `details.code = missing_permission`.

## 4. Invitations

- **One person, one link.** Each address gets its own invitation row, its own random 32-byte token and its own email. Only the SHA-256 hash of the token is stored.
- **Validation before sending** (`POST /invitations/preview`, also applied by `POST /invitations/bulk`): invalid address, duplicate in the batch, already a member, already invited (pending or expired), role missing, inactive or above the inviter's access, and at most 500 rows. Group mailboxes (`sales@`, `team@`, `info@` and the like) are flagged: one mailbox is one account, never several people.
- **Expiry.** `INVITATION_TTL_HOURS` (default 72). An expired invitation can be resent, which issues a new token and expiry and kills the old link. Resend waits 60 seconds between sends to the same person.
- **Single use.** Accepting locks the invitation row, checks the token hash again, checks the role is still active, creates or reuses the identity, adds the membership and marks the invitation accepted with the new member id, all in one transaction. A second use answers "already used".
- **Account creation once.** A new person sets a password (12 to 128 characters) on the invitation page; their email counts as verified because they received the link. Later they sign in normally and can reset their password with the existing reset flow. An existing account joins with its current password and identity.
- **Revoke.** Revoked invitations stay in the list for the record and their links stop working.
- **Email.** Plain text and HTML, from the organization's name, with reply-to set to the inviter. Delivery uses the existing email queue and worker. Links are returned by the API only when no email transport is configured outside production (development and tests), never in production.

## 5. Audit trail

Every change writes an audit entry with actor, request id, IP and user agent:

| Action | When |
|---|---|
| `role.created`, `role.updated` (with added, removed and scope-changed permissions), `role.duplicated`, `role.deactivated`, `role.reactivated`, `role.deleted` | Role changes |
| `member.updated` (role changes, with before and after), `member.deactivated`, `member.reactivated` | User changes |
| `invitation.created`, `invitation.resent`, `invitation.revoked`, `invitation.batch_sent`, `member.joined` (on acceptance) | Invitations |

## 6. Starter roles and templates

At onboarding each organization gets Owner and Administrator (locked) plus Sales Manager, Sales Representative, Billing Manager, Billing Executive and Viewer (editable). In the role editor the admin can also start from Sales Administrator, Regional Sales Manager, Account Executive, Sales Operations, Finance & Billing and Read-only User. Templates only pre-fill the editor; the saved role is the organization's own and remembers the template in `template_key` for reference.

## 7. Database (migration 0012_access_control)

- `users.last_login_at`, set on sign-up, sign-in and invitation acceptance.
- `roles.status` (`active`/`inactive`), `roles.template_key`; seeded roles other than Owner and Administrator become editable (`is_system = false`); unique index on `(organization_id, lower(name))` (existing duplicates are renamed with a suffix first); check that a system role stays active.
- New permissions: `dashboard:read`, `report:export`, and scoped `lead|company|contact|deal|activity|quotation|invoice:assign`. Backfill keeps every existing ability: every role gets the dashboard, roles that read reports may export them, roles that write a record type may assign within the same scope, and Owner and Administrator get everything.
- `invitations`: `name`, `batch_id`, `send_count`, `last_sent_at`, `revoked_by`, `accepted_member_id`, `personal_message`, and `invitations_list_idx`. The app role still cannot delete invitations.
- `email_messages.body_html`, and `app_claim_email_messages` returns it.
- The down migration reverses all of it.

## 8. Tests

| Suite | Ids | What they prove |
|---|---|---|
| Database | DB-ACC-001…004 | Locking and templates, backfill, unique names and locked roles active, invitation columns and no delete |
| API | ACC-CAT-001…003 | Every code is in exactly one plain action and every action is enforced; templates are valid; CSV and paste parsing; shared mailboxes |
| API | ACC-ROLE-001…003 | Create, edit in place with immediate effect, duplicate, deactivate, reactivate and delete rules |
| API | ACC-SCOPE-001…003 | Own, team and all on a custom role; the Assign action; direct API calls refused, including dashboard and report export |
| API | ACC-INV-001…006 | Validation, bulk invite with different roles, one-time account creation, single-use links, second organization with one identity, expiry, resend, revoke, re-invite, no double membership |
| API | ACC-USR-001…003 | Directory search, filters, paging, last sign-in; deactivation and reactivation take effect at once; last owner and self-change protection |
| API | ACC-SEC-001…004 | Escalation guard, tenant isolation, audit entries, no links returned when email is really delivered |
| Browser | E2E-ACC-001 | An admin builds a custom role in the guided editor, pastes a list (an invalid address, a duplicate and a group mailbox are flagged), sends two invitations with different roles; one person accepts, creates a password, sees exactly the allowed modules, reuses the link (refused) and signs in again later; the owner revokes the other invitation and deactivates the new user |

Results: `docs/testing/TEST_REPORT.md`.

## 9. Known limitations

- "Own" means records assigned to the person. There is no separate "records I created" level.
- "Approve" is permission to perform the approving action (issue or void an invoice, send a quotation); there is no multi-step approval workflow.
- Real invitation emails need SMTP configured (`EMAIL_TRANSPORT=smtp`). Without it, development shows the links on screen.
- The organization's basic profile (`GET /organization`) is readable by every active member so the app can load; editing still needs `org:manage`.
- Permissions themselves are defined by the app; an organization cannot invent a new permission, only combine the existing ones.
