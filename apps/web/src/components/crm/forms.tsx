"use client";

import { useEffect, useState, type FormEvent } from "react";
import { apiPatch, apiPost } from "@/lib/api";
import {
  COMPANY_SIZES,
  TAX_STATUSES,
  dropEmpty,
  nullEmpty,
  type Company,
  type Contact,
  type Deal,
  type Lead,
  type Pipeline,
} from "@/lib/crm";
import { fullName, fromLocalInput, toLocalInput } from "@/lib/format";
import { useSession } from "@/lib/session";
import { useResource } from "@/lib/use-resource";
import { useSubmit } from "@/lib/use-submit";
import { Actions, Alert, Button, Dialog, Field, Input, Row, Select, Textarea } from "@/components/ui";
import {
  CountrySelect,
  CurrencySelect,
  RegionInput,
  customerTaxIdTypes,
  hasRegionList,
  regionFieldLabel,
} from "@/components/geo/fields";
import { DuplicateAlert, MemberSelect, RecordPicker, crmStyles as s, useMembers } from "./common";

const PHONE_EXAMPLE: Record<string, string> = {
  IN: "+91 98450 12345",
  AE: "+971 50 123 4567",
  GB: "+44 20 7946 0958",
  US: "+1 415 555 0132",
};

const tagsToText = (tags: string[] | undefined) => (tags ?? []).join(", ");
const textToTags = (text: string) =>
  text
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);

// ------------------------------------------------------------------ lead
const BLANK_LEAD = {
  first_name: "",
  last_name: "",
  company_name: "",
  email: "",
  phone: "",
  job_title: "",
  website: "",
  source: "",
  city: "",
  country: "",
  region_code: "",
  next_follow_up_at: "",
  description: "",
  tags: "",
  owner_member_id: "",
};

export function LeadDialog({
  open,
  lead,
  onClose,
  onSaved,
}: {
  open: boolean;
  lead?: Lead;
  onClose: () => void;
  onSaved: (lead: Lead) => void;
}) {
  const [form, setForm] = useState(BLANK_LEAD);
  const { org } = useSession();
  const { members } = useMembers();
  const { busy, error, fieldErrors, run, duplicate } = useSubmit();
  useEffect(() => {
    if (!open) return;
    setForm(
      lead
        ? {
            first_name: lead.first_name,
            last_name: lead.last_name ?? "",
            company_name: lead.company_name ?? "",
            email: lead.email ?? "",
            phone: lead.phone ?? "",
            job_title: lead.job_title ?? "",
            website: lead.website ?? "",
            source: lead.source ?? "",
            city: lead.city ?? "",
            country: lead.country ?? "",
            region_code: lead.region_code ?? "",
            next_follow_up_at: toLocalInput(lead.next_follow_up_at),
            description: lead.description ?? "",
            tags: tagsToText(lead.tags),
            owner_member_id: lead.owner_member_id,
          }
        : { ...BLANK_LEAD, country: org?.country ?? "" },
    );
  }, [open, lead, org]);

  async function save(confirm = false) {
    const { tags, next_follow_up_at, owner_member_id, ...fields } = form;
    const payload = {
      ...(lead ? nullEmpty(fields) : dropEmpty(fields)),
      tags: textToTags(tags),
      next_follow_up_at: fromLocalInput(next_follow_up_at),
      ...(owner_member_id ? { owner_member_id } : {}),
      ...(confirm ? { confirm_duplicate: true } : {}),
    };
    const res = await run(() =>
      lead ? apiPatch<Lead>(`/leads/${lead.id}`, payload) : apiPost<Lead>("/leads", payload),
    );
    if (res) onSaved(res);
  }
  const set = (k: keyof typeof BLANK_LEAD) => (e: { target: { value: string } }) =>
    setForm({ ...form, [k]: e.target.value });

  return (
    <Dialog open={open} title={lead ? `Edit ${lead.number}` : "New lead"} onClose={onClose} wide>
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void save();
        }}
        noValidate
      >
        {duplicate ? (
          <DuplicateAlert error={duplicate} onConfirm={() => void save(true)} />
        ) : error ? (
          <Alert>{error}</Alert>
        ) : null}
        <Row>
          <Field label="First name" htmlFor="lead_first" error={fieldErrors.first_name}>
            <Input id="lead_first" value={form.first_name} onChange={set("first_name")} />
          </Field>
          <Field label="Last name" htmlFor="lead_last">
            <Input id="lead_last" value={form.last_name} onChange={set("last_name")} />
          </Field>
        </Row>
        <Row>
          <Field label="Company" htmlFor="lead_company">
            <Input id="lead_company" value={form.company_name} onChange={set("company_name")} />
          </Field>
          <Field label="Job title" htmlFor="lead_title">
            <Input id="lead_title" value={form.job_title} onChange={set("job_title")} />
          </Field>
        </Row>
        <Row>
          <Field label="Email" htmlFor="lead_email" error={fieldErrors.email}>
            <Input id="lead_email" type="email" value={form.email} onChange={set("email")} />
          </Field>
          <Field label="Phone" htmlFor="lead_phone" error={fieldErrors.phone}>
            <Input
              id="lead_phone"
              type="tel"
              value={form.phone}
              onChange={set("phone")}
              placeholder={PHONE_EXAMPLE[form.country] ?? "+44 20 7946 0958"}
            />
          </Field>
        </Row>
        <Row>
          <Field label="Source" htmlFor="lead_source" hint="e.g. website, referral, trade show">
            <Input id="lead_source" value={form.source} onChange={set("source")} list="lead-sources" />
          </Field>
          <Field label="Website" htmlFor="lead_website" error={fieldErrors.website}>
            <Input id="lead_website" value={form.website} onChange={set("website")} />
          </Field>
        </Row>
        <datalist id="lead-sources">
          {[
            "website",
            "referral",
            "trade show",
            "cold call",
            "email campaign",
            "partner",
            "social media",
          ].map((v) => (
            <option key={v} value={v} />
          ))}
        </datalist>
        <Row>
          <Field label="Country" htmlFor="lead_country" error={fieldErrors.country}>
            <CountrySelect
              id="lead_country"
              value={form.country}
              onChange={(v) => setForm({ ...form, country: v, region_code: "" })}
            />
          </Field>
          <Field label="City" htmlFor="lead_city">
            <Input id="lead_city" value={form.city} onChange={set("city")} />
          </Field>
        </Row>
        {hasRegionList(form.country) ? (
          <Row>
            <Field
              label={regionFieldLabel(form.country)}
              htmlFor="lead_state"
              error={fieldErrors.region_code}
            >
              <RegionInput
                id="lead_state"
                country={form.country}
                value={form.region_code}
                onChange={(v) => setForm({ ...form, region_code: v })}
              />
            </Field>
            <span />
          </Row>
        ) : null}
        <Row>
          <Field label="Next follow-up" htmlFor="lead_follow">
            <Input
              id="lead_follow"
              type="datetime-local"
              value={form.next_follow_up_at}
              onChange={set("next_follow_up_at")}
            />
          </Field>
          <Field label="Owner" htmlFor="lead_owner">
            <MemberSelect
              id="lead_owner"
              value={form.owner_member_id}
              onChange={(v) => setForm({ ...form, owner_member_id: v })}
              members={members}
              allowAll="Me"
            />
          </Field>
        </Row>
        <Field label="Tags" htmlFor="lead_tags" hint="Separate with commas">
          <Input id="lead_tags" value={form.tags} onChange={set("tags")} />
        </Field>
        <Field label="Notes" htmlFor="lead_desc">
          <Textarea id="lead_desc" value={form.description} onChange={set("description")} />
        </Field>
        <Actions>
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!form.first_name.trim()}>
            {lead ? "Save changes" : "Create lead"}
          </Button>
        </Actions>
      </form>
    </Dialog>
  );
}

// ------------------------------------------------------------------ company
export function CompanyFields({
  form,
  setForm,
  fieldErrors,
  prefix = "co",
}: {
  form: Record<string, string>;
  setForm: (f: Record<string, string>) => void;
  fieldErrors: Record<string, string>;
  prefix?: string;
}) {
  const { org } = useSession();
  const set = (k: string) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  const country = form.country || org?.country || "IN";
  const idTypes = customerTaxIdTypes(country);
  const idType = idTypes.find((t) => t.value === form.tax_id_type) ?? idTypes[0];
  const registered = (form.tax_status ?? "unregistered") === "registered";
  const indianGst = org?.tax_regime === "in_gst" && country === "IN";
  return (
    <>
      <Row>
        <Field label="Company name" htmlFor={`${prefix}_name`} error={fieldErrors.name}>
          <Input id={`${prefix}_name`} value={form.name ?? ""} onChange={set("name")} />
        </Field>
        <Field label="Website" htmlFor={`${prefix}_website`} error={fieldErrors.website}>
          <Input
            id={`${prefix}_website`}
            value={form.website ?? ""}
            onChange={set("website")}
            placeholder="example.com"
          />
        </Field>
      </Row>
      <Row>
        <Field label="Country" htmlFor={`${prefix}_country`} error={fieldErrors.country}>
          <CountrySelect
            id={`${prefix}_country`}
            value={country}
            onChange={(v) =>
              setForm({ ...form, country: v, region_code: "", tax_id_type: "", tax_detail: "" })
            }
          />
        </Field>
        {hasRegionList(country) ? (
          <Field
            label={regionFieldLabel(country)}
            htmlFor={`${prefix}_state`}
            error={fieldErrors.region_code}
          >
            <RegionInput
              id={`${prefix}_state`}
              country={country}
              value={form.region_code ?? ""}
              onChange={(v) => setForm({ ...form, region_code: v })}
            />
          </Field>
        ) : (
          <span />
        )}
      </Row>
      <Row>
        <Field label="Tax status" htmlFor={`${prefix}_tax_status`} error={fieldErrors.tax_status}>
          <Select
            id={`${prefix}_tax_status`}
            value={form.tax_status ?? "unregistered"}
            onChange={set("tax_status")}
          >
            {TAX_STATUSES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label={`${idType?.label ?? "Tax ID"}${registered ? "" : " (optional)"}`}
          htmlFor={`${prefix}_tax_id`}
          error={fieldErrors.tax_id ?? fieldErrors.tax_id_type}
          hint={
            country === "IN" && idType?.value === "IN_GSTIN"
              ? "15 characters; state and PAN are filled from it"
              : idType?.example
                ? `e.g. ${idType.example}`
                : undefined
          }
        >
          <Input
            id={`${prefix}_tax_id`}
            value={form.tax_id ?? ""}
            onChange={(e) => setForm({ ...form, tax_id: e.target.value.toUpperCase() })}
            maxLength={40}
          />
        </Field>
      </Row>
      {idTypes.length > 1 || indianGst ? (
        <Row>
          {idTypes.length > 1 ? (
            <Field label="Tax ID type" htmlFor={`${prefix}_tax_id_type`}>
              <Select id={`${prefix}_tax_id_type`} value={idType?.value ?? ""} onChange={set("tax_id_type")}>
                {idTypes.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </Select>
            </Field>
          ) : (
            <span />
          )}
          {indianGst ? (
            <Field label="GST category" htmlFor={`${prefix}_tax_detail`} error={fieldErrors.tax_detail}>
              <Select id={`${prefix}_tax_detail`} value={form.tax_detail ?? ""} onChange={set("tax_detail")}>
                <option value="">Regular</option>
                <option value="composition">Composition dealer</option>
                <option value="sez">SEZ unit or developer</option>
              </Select>
            </Field>
          ) : (
            <span />
          )}
        </Row>
      ) : null}
      <Row>
        <Field
          label="Billing currency"
          htmlFor={`${prefix}_currency`}
          hint="New quotations and invoices for this customer start in this currency"
          error={fieldErrors.default_currency}
        >
          <CurrencySelect
            id={`${prefix}_currency`}
            value={form.default_currency ?? ""}
            onChange={(v) => setForm({ ...form, default_currency: v })}
            emptyLabel={`Organization currency (${org?.default_currency ?? "INR"})`}
          />
        </Field>
        <Field label="Industry" htmlFor={`${prefix}_industry`}>
          <Input id={`${prefix}_industry`} value={form.industry ?? ""} onChange={set("industry")} />
        </Field>
      </Row>
      {org?.tax_regime === "us_sales_tax" ? (
        <Field label="Sales tax" htmlFor={`${prefix}_tax_exempt`}>
          <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
            <input
              id={`${prefix}_tax_exempt`}
              type="checkbox"
              checked={form.tax_exempt === "true"}
              onChange={(e) => setForm({ ...form, tax_exempt: e.target.checked ? "true" : "" })}
            />{" "}
            Exempt (resale or exemption certificate on file)
          </label>
        </Field>
      ) : null}
    </>
  );
}

export function CompanyDialog({
  open,
  company,
  onClose,
  onSaved,
}: {
  open: boolean;
  company?: Company;
  onClose: () => void;
  onSaved: (c: Company) => void;
}) {
  const [form, setForm] = useState<Record<string, string>>({});
  const { members } = useMembers();
  const { can, org } = useSession();
  const priceLists = useResource<{ id: string; name: string; archived_at: string | null }[]>(
    open && can("product:read") ? "/price-lists" : null,
  );
  const { busy, error, fieldErrors, run, duplicate } = useSubmit();
  useEffect(() => {
    if (!open) return;
    setForm(
      company
        ? {
            name: company.name,
            legal_name: company.legal_name ?? "",
            website: company.website ?? "",
            country: company.country,
            region_code: company.region_code ?? "",
            tax_status: company.tax_status,
            tax_detail: company.tax_detail ?? "",
            tax_id_type: company.tax_id_type ?? "",
            tax_id: company.tax_id ?? "",
            default_currency: company.default_currency ?? "",
            tax_exempt: company.tax_exempt ? "true" : "",
            industry: company.industry ?? "",
            company_size: company.company_size ?? "",
            account_type: company.account_type,
            payment_terms_days: company.payment_terms_days?.toString() ?? "",
            credit_limit: company.credit_limit ?? "",
            description: company.description ?? "",
            tags: tagsToText(company.tags),
            owner_member_id: company.owner_member_id,
            price_list_id: company.price_list_id ?? "",
          }
        : { tax_status: "unregistered", account_type: "prospect" },
    );
  }, [open, company]);
  const set = (k: string) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  async function save(confirm = false) {
    const { tags = "", payment_terms_days = "", owner_member_id = "", tax_exempt = "", ...fields } = form;
    const payload = {
      ...(company ? nullEmpty(fields) : dropEmpty(fields)),
      ...(company || tax_exempt ? { tax_exempt: tax_exempt === "true" } : {}),
      tags: textToTags(tags),
      payment_terms_days: payment_terms_days ? Number(payment_terms_days) : null,
      ...(owner_member_id ? { owner_member_id } : {}),
      ...(confirm ? { confirm_duplicate: true } : {}),
    };
    if (company) delete (payload as Record<string, unknown>).confirm_duplicate;
    const res = await run(() =>
      company
        ? apiPatch<Company>(`/companies/${company.id}`, payload)
        : apiPost<Company>("/companies", payload),
    );
    if (res) onSaved(res);
  }

  return (
    <Dialog open={open} title={company ? `Edit ${company.name}` : "New company"} onClose={onClose} wide>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        noValidate
      >
        {duplicate ? (
          <DuplicateAlert error={duplicate} onConfirm={company ? undefined : () => void save(true)} />
        ) : error ? (
          <Alert>{error}</Alert>
        ) : null}
        <CompanyFields form={form} setForm={setForm} fieldErrors={fieldErrors} />
        <Row>
          <Field label="Account type" htmlFor="co_type">
            <Select id="co_type" value={form.account_type ?? "prospect"} onChange={set("account_type")}>
              <option value="prospect">Prospect</option>
              <option value="customer">Customer</option>
              <option value="partner">Partner</option>
              <option value="other">Other</option>
            </Select>
          </Field>
          <Field label="Company size" htmlFor="co_size">
            <Select id="co_size" value={form.company_size ?? ""} onChange={set("company_size")}>
              <option value="">Not known</option>
              {COMPANY_SIZES.map((v) => (
                <option key={v} value={v}>
                  {v} employees
                </option>
              ))}
            </Select>
          </Field>
        </Row>
        <Row>
          <Field label="Payment terms (days)" htmlFor="co_terms" error={fieldErrors.payment_terms_days}>
            <Input
              id="co_terms"
              inputMode="numeric"
              value={form.payment_terms_days ?? ""}
              onChange={set("payment_terms_days")}
            />
          </Field>
          <Field
            label={`Credit limit (${form.default_currency || org?.default_currency || "INR"})`}
            htmlFor="co_credit"
            error={fieldErrors.credit_limit}
          >
            <Input
              id="co_credit"
              inputMode="decimal"
              value={form.credit_limit ?? ""}
              onChange={set("credit_limit")}
            />
          </Field>
        </Row>
        {priceLists.data?.length ? (
          <Field
            label="Price list"
            htmlFor="co_price_list"
            hint="Customer-specific prices for new quotation lines"
            error={fieldErrors.price_list_id}
          >
            <Select id="co_price_list" value={form.price_list_id ?? ""} onChange={set("price_list_id")}>
              <option value="">Standard selling prices</option>
              {priceLists.data
                .filter((l) => !l.archived_at || l.id === form.price_list_id)
                .map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
            </Select>
          </Field>
        ) : null}
        <Row>
          <Field label="Owner" htmlFor="co_owner">
            <MemberSelect
              id="co_owner"
              value={form.owner_member_id ?? ""}
              onChange={(v) => setForm({ ...form, owner_member_id: v })}
              members={members}
              allowAll="Me"
            />
          </Field>
          <Field label="Tags" htmlFor="co_tags" hint="Separate with commas">
            <Input id="co_tags" value={form.tags ?? ""} onChange={set("tags")} />
          </Field>
        </Row>
        <Field label="Notes" htmlFor="co_desc">
          <Textarea id="co_desc" value={form.description ?? ""} onChange={set("description")} />
        </Field>
        <Actions>
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!form.name?.trim()}>
            {company ? "Save changes" : "Create company"}
          </Button>
        </Actions>
      </form>
    </Dialog>
  );
}

// ------------------------------------------------------------------ contact
export function ContactDialog({
  open,
  contact,
  companyId,
  onClose,
  onSaved,
}: {
  open: boolean;
  contact?: Contact;
  companyId?: string;
  onClose: () => void;
  onSaved: (c: Contact) => void;
}) {
  const [form, setForm] = useState<Record<string, string>>({});
  const [company, setCompany] = useState<{ id: string; label: string } | null>(null);
  const [primary, setPrimary] = useState(false);
  const { busy, error, fieldErrors, run, duplicate } = useSubmit();
  useEffect(() => {
    if (!open) return;
    setForm(
      contact
        ? {
            first_name: contact.first_name,
            last_name: contact.last_name ?? "",
            email: contact.email ?? "",
            phone: contact.phone ?? "",
            job_title: contact.job_title ?? "",
            department: contact.department ?? "",
          }
        : {},
    );
    setPrimary(contact?.is_primary ?? false);
    setCompany(
      contact?.company_id
        ? { id: contact.company_id, label: contact.company_name ?? "Company" }
        : companyId
          ? { id: companyId, label: "This company" }
          : null,
    );
  }, [open, contact, companyId]);
  const set = (k: string) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  async function save() {
    const payload = {
      ...(contact ? nullEmpty(form) : dropEmpty(form)),
      company_id: company?.id ?? null,
      ...(company ? { is_primary: primary } : {}),
    };
    const res = await run(() =>
      contact
        ? apiPatch<Contact>(`/contacts/${contact.id}`, payload)
        : apiPost<Contact>("/contacts", payload),
    );
    if (res) onSaved(res);
  }

  return (
    <Dialog open={open} title={contact ? `Edit ${fullName(contact)}` : "New contact"} onClose={onClose} wide>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        noValidate
      >
        {duplicate ? <DuplicateAlert error={duplicate} /> : error ? <Alert>{error}</Alert> : null}
        <Row>
          <Field label="First name" htmlFor="ct_first" error={fieldErrors.first_name}>
            <Input id="ct_first" value={form.first_name ?? ""} onChange={set("first_name")} />
          </Field>
          <Field label="Last name" htmlFor="ct_last">
            <Input id="ct_last" value={form.last_name ?? ""} onChange={set("last_name")} />
          </Field>
        </Row>
        <Row>
          <Field label="Email" htmlFor="ct_email" error={fieldErrors.email}>
            <Input id="ct_email" type="email" value={form.email ?? ""} onChange={set("email")} />
          </Field>
          <Field label="Phone" htmlFor="ct_phone" error={fieldErrors.phone}>
            <Input id="ct_phone" type="tel" value={form.phone ?? ""} onChange={set("phone")} />
          </Field>
        </Row>
        <Row>
          <Field label="Job title" htmlFor="ct_title">
            <Input id="ct_title" value={form.job_title ?? ""} onChange={set("job_title")} />
          </Field>
          <Field label="Department" htmlFor="ct_dept">
            <Input id="ct_dept" value={form.department ?? ""} onChange={set("department")} />
          </Field>
        </Row>
        {!companyId ? (
          <Field label="Company" htmlFor="ct_company" error={fieldErrors.company_id}>
            <RecordPicker
              id="ct_company"
              endpoint="/companies"
              value={company}
              onChange={setCompany}
              labelOf={(r) => String(r.name)}
              placeholder="Search companies"
            />
          </Field>
        ) : null}
        {company ? (
          <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13, marginBottom: 16 }}>
            <input type="checkbox" checked={primary} onChange={(e) => setPrimary(e.target.checked)} /> Primary
            contact for the company
          </label>
        ) : null}
        <Actions>
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!form.first_name?.trim()}>
            {contact ? "Save changes" : "Create contact"}
          </Button>
        </Actions>
      </form>
    </Dialog>
  );
}

// ------------------------------------------------------------------ deal
export function DealDialog({
  open,
  deal,
  company: fixedCompany,
  onClose,
  onSaved,
}: {
  open: boolean;
  deal?: Deal;
  company?: { id: string; label: string };
  onClose: () => void;
  onSaved: (d: Deal) => void;
}) {
  const pipelines = useResource<Pipeline[]>(open && !deal ? "/pipelines" : null);
  const { members } = useMembers();
  const [form, setForm] = useState<Record<string, string>>({});
  const [company, setCompany] = useState<{ id: string; label: string } | null>(null);
  const [contact, setContact] = useState<{ id: string; label: string } | null>(null);
  const { busy, error, fieldErrors, run } = useSubmit();
  useEffect(() => {
    if (!open) return;
    setForm(
      deal
        ? {
            name: deal.name,
            value: deal.value,
            currency: deal.currency,
            expected_close_date: deal.expected_close_date ?? "",
            source: deal.source ?? "",
            competitor: deal.competitor ?? "",
            description: deal.description ?? "",
            tags: tagsToText(deal.tags),
            owner_member_id: deal.owner_member_id,
          }
        : { value: "" },
    );
    setCompany(deal ? { id: deal.company_id, label: deal.company_name } : (fixedCompany ?? null));
    setContact(
      deal?.primary_contact_id
        ? { id: deal.primary_contact_id, label: deal.primary_contact_name ?? "Contact" }
        : null,
    );
  }, [open, deal, fixedCompany]);
  const defaultPipeline = pipelines.data?.find((p) => p.is_default) ?? pipelines.data?.[0];
  const pipeline = pipelines.data?.find((p) => p.id === form.pipeline_id) ?? defaultPipeline;
  const set = (k: string) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  async function save() {
    const { tags = "", owner_member_id = "", pipeline_id = "", stage_id = "", ...fields } = form;
    const payload = {
      ...(deal ? nullEmpty(fields) : dropEmpty(fields)),
      value: fields.value ? fields.value : "0",
      tags: textToTags(tags),
      company_id: company?.id,
      primary_contact_id: contact?.id ?? null,
      ...(owner_member_id ? { owner_member_id } : {}),
      ...(!deal && pipeline_id ? { pipeline_id } : {}),
      ...(!deal && stage_id ? { stage_id } : {}),
    };
    const res = await run(() =>
      deal ? apiPatch<Deal>(`/deals/${deal.id}`, payload) : apiPost<Deal>("/deals", payload),
    );
    if (res) onSaved(res);
  }

  return (
    <Dialog open={open} title={deal ? `Edit ${deal.number}` : "New deal"} onClose={onClose} wide>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        noValidate
      >
        {error ? <Alert>{error}</Alert> : null}
        <Field label="Deal name" htmlFor="deal_name" error={fieldErrors.name}>
          <Input id="deal_name" value={form.name ?? ""} onChange={set("name")} />
        </Field>
        {!fixedCompany ? (
          <Field label="Company" htmlFor="deal_company" error={fieldErrors.company_id}>
            <RecordPicker
              id="deal_company"
              endpoint="/companies"
              value={company}
              onChange={(v) => {
                setCompany(v);
                setContact(null);
              }}
              labelOf={(r) => String(r.name)}
              placeholder="Search companies"
            />
          </Field>
        ) : null}
        {company ? (
          <Field label="Primary contact" htmlFor="deal_contact" error={fieldErrors.primary_contact_id}>
            <RecordPicker
              id="deal_contact"
              endpoint="/contacts"
              value={contact}
              onChange={setContact}
              labelOf={(r) => fullName(r as { first_name: string; last_name: string | null })}
              placeholder="Search this company's contacts"
              extraQuery={`&company_id=${company.id}`}
            />
          </Field>
        ) : null}
        <Row>
          <Field label="Value" htmlFor="deal_value" error={fieldErrors.value}>
            <Input
              id="deal_value"
              inputMode="decimal"
              value={form.value ?? ""}
              onChange={set("value")}
              placeholder="0.00"
            />
          </Field>
          <Field label="Currency" htmlFor="deal_currency" error={fieldErrors.currency}>
            <CurrencySelect
              id="deal_currency"
              value={form.currency ?? ""}
              onChange={(v) => setForm({ ...form, currency: v })}
              emptyLabel="Customer's billing currency"
            />
          </Field>
        </Row>
        <Row>
          <Field label="Expected close" htmlFor="deal_close" error={fieldErrors.expected_close_date}>
            <Input
              id="deal_close"
              type="date"
              value={form.expected_close_date ?? ""}
              onChange={set("expected_close_date")}
            />
          </Field>
        </Row>
        {!deal && pipelines.data ? (
          <Row>
            <Field label="Pipeline" htmlFor="deal_pipeline">
              <Select
                id="deal_pipeline"
                value={pipeline?.id ?? ""}
                onChange={(e) => setForm({ ...form, pipeline_id: e.target.value, stage_id: "" })}
              >
                {pipelines.data.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Stage" htmlFor="deal_stage">
              <Select id="deal_stage" value={form.stage_id ?? ""} onChange={set("stage_id")}>
                <option value="">First stage</option>
                {pipeline?.stages
                  .filter((st) => st.kind === "open")
                  .map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.name}
                    </option>
                  ))}
              </Select>
            </Field>
          </Row>
        ) : null}
        <Row>
          <Field label="Owner" htmlFor="deal_owner">
            <MemberSelect
              id="deal_owner"
              value={form.owner_member_id ?? ""}
              onChange={(v) => setForm({ ...form, owner_member_id: v })}
              members={members}
              allowAll="Me"
            />
          </Field>
          <Field label="Source" htmlFor="deal_source">
            <Input id="deal_source" value={form.source ?? ""} onChange={set("source")} />
          </Field>
        </Row>
        <Field label="Tags" htmlFor="deal_tags" hint="Separate with commas">
          <Input id="deal_tags" value={form.tags ?? ""} onChange={set("tags")} />
        </Field>
        <Field label="Notes" htmlFor="deal_desc">
          <Textarea id="deal_desc" value={form.description ?? ""} onChange={set("description")} />
        </Field>
        <Actions>
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!form.name?.trim() || !company}>
            {deal ? "Save changes" : "Create deal"}
          </Button>
        </Actions>
      </form>
    </Dialog>
  );
}

// ------------------------------------------------------------------ lead conversion
interface ConvertResult {
  company: Company;
  contact: Contact;
  deal: Deal | null;
}

export function ConvertDialog({
  open,
  lead,
  onClose,
  onConverted,
}: {
  open: boolean;
  lead: Lead;
  onClose: () => void;
  onConverted: (r: ConvertResult) => void;
}) {
  const [companyMode, setCompanyMode] = useState<"new" | "existing">("new");
  const [contactMode, setContactMode] = useState<"new" | "existing">("new");
  const [existingCompany, setExistingCompany] = useState<{ id: string; label: string } | null>(null);
  const [existingContact, setExistingContact] = useState<{ id: string; label: string } | null>(null);
  const [companyForm, setCompanyForm] = useState<Record<string, string>>({});
  const [withDeal, setWithDeal] = useState(true);
  const [deal, setDeal] = useState({ name: "", value: "", expected_close_date: "" });
  const { busy, error, fieldErrors, run, duplicate } = useSubmit();

  useEffect(() => {
    if (!open) return;
    setCompanyMode("new");
    setContactMode("new");
    setExistingCompany(null);
    setExistingContact(null);
    setCompanyForm({
      name: lead.company_name ?? "",
      website: lead.website ?? "",
      tax_status: "unregistered",
      country: lead.country ?? "",
      region_code: lead.region_code ?? "",
      industry: lead.industry ?? "",
    });
    setDeal({
      name: `${lead.company_name ?? fullName(lead)} opportunity`,
      value: "",
      expected_close_date: "",
    });
    setWithDeal(true);
  }, [open, lead]);

  async function convert(confirm = false) {
    const company =
      companyMode === "existing"
        ? { mode: "existing", id: existingCompany?.id }
        : { mode: "new", ...dropEmpty(companyForm) };
    const body = {
      company,
      contact: contactMode === "existing" ? { mode: "existing", id: existingContact?.id } : { mode: "new" },
      ...(withDeal ? { deal: dropEmpty(deal) } : {}),
      ...(confirm ? { confirm_duplicate: true } : {}),
    };
    const res = await run(() => apiPost<ConvertResult>(`/leads/${lead.id}/convert`, body));
    if (res) onConverted(res);
  }
  const ready =
    (companyMode === "new"
      ? Boolean(companyForm.name?.trim() || lead.company_name)
      : Boolean(existingCompany)) &&
    (contactMode === "new" || Boolean(existingContact)) &&
    (!withDeal || Boolean(deal.name.trim()));

  return (
    <Dialog open={open} title={`Convert ${lead.number}`} onClose={onClose} wide>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void convert();
        }}
        noValidate
      >
        <p className="muted" style={{ marginTop: 0, fontSize: 13 }}>
          Creates the customer records in one step. Existing companies and contacts are matched by tax ID,
          email, name and website, so nothing is created twice.
        </p>
        {duplicate ? (
          <DuplicateAlert error={duplicate} onConfirm={() => void convert(true)} />
        ) : error ? (
          <Alert>{error}</Alert>
        ) : null}

        <h3 style={{ fontSize: 14, margin: "12px 0 8px" }}>Company</h3>
        <div className={s.choice} role="radiogroup" aria-label="Company">
          <label>
            <input type="radio" checked={companyMode === "new"} onChange={() => setCompanyMode("new")} />{" "}
            Create a new company
          </label>
          <label>
            <input
              type="radio"
              checked={companyMode === "existing"}
              onChange={() => setCompanyMode("existing")}
            />{" "}
            Use an existing company
          </label>
        </div>
        {companyMode === "new" ? (
          <CompanyFields form={companyForm} setForm={setCompanyForm} fieldErrors={fieldErrors} prefix="cv" />
        ) : (
          <Field label="Existing company" htmlFor="cv_existing_company">
            <RecordPicker
              id="cv_existing_company"
              endpoint="/companies"
              value={existingCompany}
              onChange={setExistingCompany}
              labelOf={(r) => String(r.name)}
              placeholder="Search companies"
            />
          </Field>
        )}

        <h3 style={{ fontSize: 14, margin: "12px 0 8px" }}>Contact</h3>
        <div className={s.choice} role="radiogroup" aria-label="Contact">
          <label>
            <input type="radio" checked={contactMode === "new"} onChange={() => setContactMode("new")} />{" "}
            Create {fullName(lead)} as a contact
          </label>
          <label>
            <input
              type="radio"
              checked={contactMode === "existing"}
              onChange={() => setContactMode("existing")}
            />{" "}
            Use an existing contact
          </label>
        </div>
        {contactMode === "existing" ? (
          <Field label="Existing contact" htmlFor="cv_existing_contact">
            <RecordPicker
              id="cv_existing_contact"
              endpoint="/contacts"
              value={existingContact}
              onChange={setExistingContact}
              labelOf={(r) =>
                `${fullName(r as { first_name: string; last_name: string | null })}${r.email ? ` (${String(r.email)})` : ""}`
              }
              placeholder="Search contacts"
            />
          </Field>
        ) : null}

        <h3 style={{ fontSize: 14, margin: "12px 0 8px" }}>Deal</h3>
        <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13, marginBottom: 12 }}>
          <input type="checkbox" checked={withDeal} onChange={(e) => setWithDeal(e.target.checked)} /> Create
          a deal
        </label>
        {withDeal ? (
          <>
            <Field label="Deal name" htmlFor="cv_deal_name">
              <Input
                id="cv_deal_name"
                value={deal.name}
                onChange={(e) => setDeal({ ...deal, name: e.target.value })}
              />
            </Field>
            <Row>
              <Field
                label="Value"
                hint="In the customer's billing currency"
                htmlFor="cv_deal_value"
                error={fieldErrors.value}
              >
                <Input
                  id="cv_deal_value"
                  inputMode="decimal"
                  value={deal.value}
                  onChange={(e) => setDeal({ ...deal, value: e.target.value })}
                />
              </Field>
              <Field label="Expected close" htmlFor="cv_deal_close">
                <Input
                  id="cv_deal_close"
                  type="date"
                  value={deal.expected_close_date}
                  onChange={(e) => setDeal({ ...deal, expected_close_date: e.target.value })}
                />
              </Field>
            </Row>
          </>
        ) : null}
        <Actions>
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!ready}>
            Convert lead
          </Button>
        </Actions>
      </form>
    </Dialog>
  );
}
