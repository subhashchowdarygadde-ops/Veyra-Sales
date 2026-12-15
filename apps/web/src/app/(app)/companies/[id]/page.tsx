"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useState, type FormEvent } from "react";
import { apiDelete, apiPost } from "@/lib/api";
import {
  DEAL_STATUS,
  GST_TREATMENTS,
  STATES,
  stateName,
  type Activity,
  type Address,
  type Company,
  type Contact,
} from "@/lib/crm";
import type { BillingSummary, Invoice } from "@/lib/billing";
import { formatDate, formatMoney, fullName } from "@/lib/format";
import { useSession } from "@/lib/session";
import { useResource } from "@/lib/use-resource";
import { useSubmit } from "@/lib/use-submit";
import {
  Actions,
  Alert,
  Badge,
  Button,
  ButtonLink,
  Dialog,
  Field,
  Input,
  KeyValue,
  Loading,
  PageHeader,
  Panel,
  Row,
  Select,
} from "@/components/ui";
import { ActivityPanel } from "@/components/crm/activity-panel";
import { TagList, crmStyles as s, useMembers } from "@/components/crm/common";
import { CompanyDialog, ContactDialog, DealDialog } from "@/components/crm/forms";
import { InvoiceStatusBadge } from "@/components/billing/billing";

interface Overview {
  company: Company;
  addresses: Address[];
  contacts:
    | Pick<Contact, "id" | "first_name" | "last_name" | "email" | "phone" | "job_title" | "is_primary">[]
    | null;
  deals: {
    items: {
      id: string;
      number: string;
      name: string;
      status: "open" | "won" | "lost";
      value: string;
      currency: string;
      stage_name: string;
      expected_close_date: string | null;
    }[];
    open: { count: number; value: string };
    won: { count: number; value: string };
  } | null;
  activities: Activity[] | null;
}

/** Customer 360: one page with everything the CRM knows about an account. */
export default function CompanyPage() {
  const { id } = useParams<{ id: string }>();
  const { can } = useSession();
  const { nameOf } = useMembers();
  const view = useResource<Overview>(`/companies/${id}/overview`);
  const [editing, setEditing] = useState(false);
  const [addingContact, setAddingContact] = useState(false);
  const [addingDeal, setAddingDeal] = useState(false);
  const [addingAddress, setAddingAddress] = useState(false);
  const { run, error } = useSubmit();

  if (view.loading && !view.data) return <Loading />;
  if (view.error || !view.data) return <Alert>{view.error?.message ?? "Company not found"}</Alert>;
  const { company: c, addresses, contacts, deals } = view.data;
  const canWrite = can("company:write") && !c.archived_at;

  async function archive() {
    const ok = await run(() => apiPost(`/companies/${c.id}/${c.archived_at ? "restore" : "archive"}`));
    if (ok) await view.reload();
  }
  async function removeAddress(addressId: string) {
    await run(() => apiDelete(`/addresses/${addressId}`));
    await view.reload();
  }

  return (
    <>
      <div className={s.crumbs}>
        <Link href="/companies">Companies</Link> / {c.name}
      </div>
      <PageHeader
        title={c.name}
        description={
          [c.legal_name && c.legal_name !== c.name ? c.legal_name : null, c.industry, stateName(c.state_code)]
            .filter(Boolean)
            .join(" · ") || undefined
        }
        actions={
          <>
            {canWrite ? <Button onClick={() => setEditing(true)}>Edit</Button> : null}
            {can("company:write") ? (
              <Button variant="ghost" onClick={() => void archive()}>
                {c.archived_at ? "Restore" : "Archive"}
              </Button>
            ) : null}
            {can("deal:write") && !c.archived_at ? (
              <Button variant="primary" onClick={() => setAddingDeal(true)}>
                New deal
              </Button>
            ) : null}
          </>
        }
      />
      {error ? <Alert>{error}</Alert> : null}
      {c.archived_at ? <Alert tone="info">This company is archived.</Alert> : null}

      <dl className={s.stats}>
        <div className={s.stat}>
          <dt>Account</dt>
          <dd>
            <Badge tone={c.account_type === "customer" ? "success" : "info"}>
              {c.account_type.charAt(0).toUpperCase() + c.account_type.slice(1)}
            </Badge>
          </dd>
        </div>
        {deals ? (
          <>
            <div className={s.stat}>
              <dt>Open pipeline ({deals.open.count})</dt>
              <dd>{formatMoney(deals.open.value)}</dd>
            </div>
            <div className={s.stat}>
              <dt>Won ({deals.won.count})</dt>
              <dd>{formatMoney(deals.won.value)}</dd>
            </div>
          </>
        ) : null}
        <BillingStats companyId={c.id} />
      </dl>

      <div className={s.detail}>
        <div>
          {deals ? (
            <Panel title="Deals">
              {deals.items.length ? (
                <ul className={s.list}>
                  {deals.items.map((d) => (
                    <li key={d.id}>
                      <span>
                        <Link href={`/deals/${d.id}`} className={s.cellMain}>
                          {d.name}
                        </Link>
                        <span className={s.cellSub}>
                          {d.number} · {d.stage_name}
                          {d.expected_close_date ? ` · closes ${formatDate(d.expected_close_date)}` : ""}
                        </span>
                      </span>
                      <span style={{ display: "flex", gap: 8, alignItems: "center" }}>
                        <span className="num">{formatMoney(d.value, d.currency)}</span>
                        <Badge tone={DEAL_STATUS[d.status].tone}>{DEAL_STATUS[d.status].label}</Badge>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                  No deals yet.
                </p>
              )}
            </Panel>
          ) : null}
          <ActivityPanel context={{ company_id: c.id }} title="Timeline" />
          <CompanyInvoices companyId={c.id} canCreate={can("invoice:write") && !c.archived_at} />
        </div>
        <div>
          <Panel title="Details">
            <KeyValue
              items={[
                ["GST treatment", GST_TREATMENTS.find((t) => t.value === c.gst_treatment)?.label],
                ["GSTIN", c.gstin ? <span style={{ fontFamily: "var(--font-mono)" }}>{c.gstin}</span> : null],
                ["PAN", c.pan],
                ["State", stateName(c.state_code)],
                [
                  "Website",
                  c.website ? (
                    <a
                      href={/^https?:/.test(c.website) ? c.website : `https://${c.website}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {c.domain ?? c.website}
                    </a>
                  ) : null,
                ],
                ["Payment terms", c.payment_terms_days !== null ? `${c.payment_terms_days} days` : null],
                ["Credit limit", c.credit_limit ? formatMoney(c.credit_limit) : null],
                ["Size", c.company_size],
                ["Owner", nameOf(c.owner_member_id)],
                ["Tags", c.tags.length ? <TagList tags={c.tags} /> : null],
              ]}
            />
            {c.description ? (
              <p style={{ fontSize: 13, whiteSpace: "pre-wrap", marginBottom: 0 }}>{c.description}</p>
            ) : null}
          </Panel>
          {contacts ? (
            <Panel
              title="Contacts"
              actions={
                can("contact:write") && !c.archived_at ? (
                  <Button onClick={() => setAddingContact(true)}>Add</Button>
                ) : null
              }
            >
              {contacts.length ? (
                <ul className={s.list}>
                  {contacts.map((ct) => (
                    <li key={ct.id}>
                      <span>
                        <span className={s.cellMain}>{fullName(ct)}</span>
                        {ct.is_primary ? (
                          <>
                            {" "}
                            <Badge tone="accent">Primary</Badge>
                          </>
                        ) : null}
                        <span className={s.cellSub}>
                          {[ct.job_title, ct.email, ct.phone].filter(Boolean).join(" · ")}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                  No contacts yet.
                </p>
              )}
            </Panel>
          ) : null}
          <Panel
            title="Addresses"
            actions={canWrite ? <Button onClick={() => setAddingAddress(true)}>Add</Button> : null}
          >
            {addresses.length ? (
              <ul className={s.list}>
                {addresses.map((a) => (
                  <li key={a.id}>
                    <span>
                      <span className={s.cellMain}>
                        {a.kind.charAt(0).toUpperCase() + a.kind.slice(1)}
                        {a.is_default ? <span className="muted"> (default)</span> : null}
                      </span>
                      <span className={s.cellSub}>
                        {[a.line1, a.line2, a.city, stateName(a.state_code), a.postal_code]
                          .filter(Boolean)
                          .join(", ")}
                      </span>
                    </span>
                    {canWrite ? (
                      <Button
                        variant="ghost"
                        onClick={() => void removeAddress(a.id)}
                        aria-label={`Remove ${a.kind} address`}
                      >
                        Remove
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                No addresses yet. A billing address is needed for invoices.
              </p>
            )}
          </Panel>
        </div>
      </div>

      <CompanyDialog
        open={editing}
        company={c}
        onClose={() => setEditing(false)}
        onSaved={() => {
          setEditing(false);
          void view.reload();
        }}
      />
      <ContactDialog
        open={addingContact}
        companyId={c.id}
        onClose={() => setAddingContact(false)}
        onSaved={() => {
          setAddingContact(false);
          void view.reload();
        }}
      />
      <DealDialog
        open={addingDeal}
        company={{ id: c.id, label: c.name }}
        onClose={() => setAddingDeal(false)}
        onSaved={() => {
          setAddingDeal(false);
          void view.reload();
        }}
      />
      <AddressDialog
        open={addingAddress}
        companyId={c.id}
        onClose={() => setAddingAddress(false)}
        onSaved={() => {
          setAddingAddress(false);
          void view.reload();
        }}
      />
    </>
  );
}

function AddressDialog({
  open,
  companyId,
  onClose,
  onSaved,
}: {
  open: boolean;
  companyId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState({
    kind: "billing",
    line1: "",
    line2: "",
    city: "",
    state_code: "",
    postal_code: "",
  });
  const { busy, error, fieldErrors, run } = useSubmit();
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm({ ...form, [k]: e.target.value });
  async function submit(e: FormEvent) {
    e.preventDefault();
    const ok = await run(() =>
      apiPost(`/companies/${companyId}/addresses`, {
        ...form,
        line2: form.line2 || null,
        postal_code: form.postal_code || null,
        state_code: form.state_code || null,
      }),
    );
    if (ok) onSaved();
  }
  return (
    <Dialog open={open} title="Add address" onClose={onClose}>
      <form onSubmit={submit} noValidate>
        {error ? <Alert>{error}</Alert> : null}
        <Field label="Type" htmlFor="addr_kind">
          <Select id="addr_kind" value={form.kind} onChange={set("kind")}>
            <option value="billing">Billing</option>
            <option value="shipping">Shipping</option>
            <option value="other">Other</option>
          </Select>
        </Field>
        <Field label="Address line 1" htmlFor="addr_line1" error={fieldErrors.line1}>
          <Input id="addr_line1" value={form.line1} onChange={set("line1")} />
        </Field>
        <Field label="Address line 2" htmlFor="addr_line2">
          <Input id="addr_line2" value={form.line2} onChange={set("line2")} />
        </Field>
        <Row>
          <Field label="City" htmlFor="addr_city" error={fieldErrors.city}>
            <Input id="addr_city" value={form.city} onChange={set("city")} />
          </Field>
          <Field label="PIN code" htmlFor="addr_pin" error={fieldErrors.postal_code}>
            <Input id="addr_pin" inputMode="numeric" value={form.postal_code} onChange={set("postal_code")} />
          </Field>
        </Row>
        <Field label="State" htmlFor="addr_state" error={fieldErrors.state_code}>
          <Select id="addr_state" value={form.state_code} onChange={set("state_code")}>
            <option value="">Choose a state</option>
            {STATES.map(([code, name]) => (
              <option key={code} value={code}>
                {name}
              </option>
            ))}
          </Select>
        </Field>
        <Actions>
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!form.line1 || !form.city}>
            Save address
          </Button>
        </Actions>
      </form>
    </Dialog>
  );
}

/** Billing figures from the billing module (shown only with permission to see invoices). */
function BillingStats({ companyId }: { companyId: string }) {
  const { can } = useSession();
  const sum = useResource<BillingSummary>(
    can("invoice:read") || can("receivable:read") ? `/companies/${companyId}/billing-summary` : null,
  );
  if (!sum.data) return null;
  const b = sum.data;
  return (
    <>
      <div className={s.stat}>
        <dt>Outstanding</dt>
        <dd data-testid="customer-outstanding">{formatMoney(b.outstanding)}</dd>
      </div>
      <div className={s.stat}>
        <dt>Overdue ({b.overdue_invoices})</dt>
        <dd style={{ color: b.overdue_invoices ? "var(--danger, #b42318)" : undefined }}>
          {formatMoney(b.overdue)}
        </dd>
      </div>
      {b.unapplied_credits !== "0.00" ? (
        <div className={s.stat}>
          <dt>Unused credit</dt>
          <dd>{formatMoney(b.unapplied_credits)}</dd>
        </div>
      ) : null}
      <div className={s.stat}>
        <dt>Last payment</dt>
        <dd style={b.last_payment ? undefined : { fontSize: 13, fontWeight: 400 }}>
          {b.last_payment ? formatMoney(b.last_payment.amount) : "None yet"}
        </dd>
      </div>
    </>
  );
}

function CompanyInvoices({ companyId, canCreate }: { companyId: string; canCreate: boolean }) {
  const { can } = useSession();
  const list = useResource<Invoice[]>(
    can("invoice:read") ? `/invoices?company_id=${companyId}&limit=8` : null,
  );
  if (!can("invoice:read")) return null;
  return (
    <Panel
      title="Invoices"
      actions={
        <>
          {can("receivable:read") ? (
            <ButtonLink variant="ghost" href={`/companies/${companyId}/statement`}>
              Statement
            </ButtonLink>
          ) : null}
          {canCreate ? (
            <ButtonLink href={`/invoices/new?company_id=${companyId}`}>New invoice</ButtonLink>
          ) : null}
        </>
      }
    >
      {list.data?.length ? (
        <ul className={s.list}>
          {list.data.map((i) => (
            <li key={i.id}>
              <span>
                <Link href={`/invoices/${i.id}`} className={s.cellMain}>
                  {i.number ?? "Draft"}
                </Link>
                <span className={s.cellSub}>
                  {formatDate(i.issue_date)} · due {formatDate(i.due_date)}
                </span>
              </span>
              <span style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <span className="num">{formatMoney(i.grand_total, i.currency)}</span>
                <InvoiceStatusBadge status={i.effective_status} />
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted" style={{ margin: 0, fontSize: 13 }}>
          No invoices yet.
        </p>
      )}
    </Panel>
  );
}
