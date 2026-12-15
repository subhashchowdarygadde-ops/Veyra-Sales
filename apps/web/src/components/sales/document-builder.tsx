"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError, apiGet, apiPatch, apiPost } from "@/lib/api";
import { STATES, type Contact } from "@/lib/crm";
import { formatMoney, fullName } from "@/lib/format";
import type { Invoice } from "@/lib/billing";
import {
  SUPPLY_TYPES,
  UNITS,
  type DocItem,
  type Product,
  type Quotation,
  type TaxCategory,
  type TaxAmount,
} from "@/lib/sales";
import { useResource } from "@/lib/use-resource";
import { useSubmit } from "@/lib/use-submit";
import { Alert, Button, Field, Input, Panel, Select, Textarea } from "@/components/ui";
import { RecordPicker } from "@/components/crm/common";
import { Totals, placeOfSupplyLabel } from "./document-view";
import s from "./sales.module.css";

interface LineForm {
  key: string;
  product_id: string;
  name: string;
  description: string;
  hsn_sac: string;
  unit: string;
  quantity: string;
  unit_price: string;
  discount_type: "" | "percent" | "amount";
  discount_value: string;
  tax_category_id: string;
}

interface Preview {
  issue_date: string;
  valid_until?: string;
  due_date?: string;
  supply_type: string;
  place_of_supply: string;
  supplier_registered: boolean;
  lines: { total: string; taxable: string; taxes: TaxAmount[] }[];
  totals: {
    currency: string;
    subtotal: string;
    discountTotal: string;
    taxableTotal: string;
    taxTotals: TaxAmount[];
    roundOff: string;
    grandTotal: string;
  };
}

let keySeq = 0;
const blankLine = (): LineForm => ({
  key: `l${++keySeq}`,
  product_id: "",
  name: "",
  description: "",
  hsn_sac: "",
  unit: "NOS",
  quantity: "1",
  unit_price: "",
  discount_type: "",
  discount_value: "",
  tax_category_id: "",
});

const fromItem = (
  it: Pick<
    DocItem,
    | "product_id"
    | "name"
    | "description"
    | "hsn_sac"
    | "unit"
    | "quantity"
    | "unit_price"
    | "discount_type"
    | "discount_value"
    | "tax_category_id"
  >,
): LineForm => ({
  key: `l${++keySeq}`,
  product_id: it.product_id ?? "",
  name: it.name,
  description: it.description ?? "",
  hsn_sac: it.hsn_sac ?? "",
  unit: it.unit,
  quantity: trimZeros(it.quantity),
  unit_price: trimZeros(it.unit_price),
  discount_type: it.discount_type ?? "",
  discount_value: it.discount_value ? trimZeros(it.discount_value) : "",
  tax_category_id: it.tax_category_id ?? "",
});

function trimZeros(v: string): string {
  if (!v.includes(".")) return v;
  return v.replace(/0+$/, "").replace(/\.$/, "");
}

const linePayload = (l: LineForm) => ({
  ...(l.product_id ? { product_id: l.product_id } : {}),
  name: l.name.trim() || undefined,
  description: l.description.trim() || null,
  hsn_sac: l.hsn_sac.trim() || null,
  unit: l.unit,
  quantity: l.quantity.trim(),
  unit_price: l.unit_price.trim() || undefined,
  discount:
    l.discount_type && l.discount_value.trim()
      ? { type: l.discount_type, value: l.discount_value.trim() }
      : null,
  ...(l.tax_category_id ? { tax_category_id: l.tax_category_id } : {}),
});

const DECIMAL = /^\d{1,14}(\.\d{1,4})?$/;

/** Create or edit a draft quotation. */
export function QuotationBuilder(props: {
  quotation?: Quotation;
  dealId?: string | null;
  companyId?: string | null;
}) {
  return <DocumentBuilder kind="quotation" {...props} />;
}

/** Create or edit a draft invoice. */
export function InvoiceBuilder({ invoice, companyId }: { invoice?: Invoice; companyId?: string | null }) {
  return <DocumentBuilder kind="invoice" invoice={invoice} companyId={companyId} />;
}

type DraftDoc = {
  issue_date: string;
  valid_until?: string;
  due_date?: string;
  prices_include_tax: boolean;
  supply_type: string;
  document_discount_type: "percent" | "amount" | null;
  document_discount_value: string | null;
  terms: string | null;
  notes: string | null;
  items: DocItem[];
};

/**
 * Create or edit a draft quotation or invoice. Totals shown here come from the API's preview
 * endpoint, which runs the same calculation as saving; the browser never computes money.
 */
function DocumentBuilder({
  kind,
  quotation,
  invoice,
  dealId,
  companyId,
}: {
  kind: "quotation" | "invoice";
  quotation?: Quotation;
  invoice?: Invoice;
  dealId?: string | null;
  companyId?: string | null;
}) {
  const router = useRouter();
  const isInvoice = kind === "invoice";
  const base = isInvoice ? "/invoices" : "/quotations";
  const existing:
    | {
        id: string;
        company_id: string;
        company_name: string;
        contact_id: string | null;
        deal_id: string | null;
      }
    | undefined = quotation ?? invoice;
  const v: DraftDoc | undefined = quotation?.current ?? invoice;
  const products = useResource<Product[]>("/products?active=true&limit=100");
  const taxes = useResource<TaxCategory[]>("/tax-categories");
  const [company, setCompany] = useState<{ id: string; label: string } | null>(
    existing ? { id: existing.company_id, label: existing.company_name } : null,
  );
  const [contactId, setContactId] = useState(existing?.contact_id ?? "");
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [form, setForm] = useState({
    issue_date: v?.issue_date ?? "",
    valid_until: v?.valid_until ?? "",
    due_date: v?.due_date ?? "",
    customer_po_number: invoice?.customer_po_number ?? "",
    prices_include_tax: v?.prices_include_tax ?? false,
    supply_type: v?.supply_type && v.supply_type !== "regular" ? v.supply_type : "",
    place_of_supply: "",
    discount_type: (v?.document_discount_type ?? "") as "" | "percent" | "amount",
    discount_value: v?.document_discount_value ? trimZeros(v.document_discount_value) : "",
    terms: v?.terms ?? "",
    notes: v?.notes ?? "",
  });
  const [lines, setLines] = useState<LineForm[]>(() =>
    v?.items.length ? v.items.map(fromItem) : [blankLine()],
  );
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewError, setPreviewError] = useState<ApiError | null>(null);
  const { run, busy, error, fieldErrors } = useSubmit();
  const set = <K extends keyof typeof form>(k: K, val: (typeof form)[K]) =>
    setForm((f) => ({ ...f, [k]: val }));

  // Start from a deal: its customer, primary contact and products.
  const dealLoaded = useRef(false);
  useEffect(() => {
    if (!dealId || existing || isInvoice || dealLoaded.current) return;
    dealLoaded.current = true;
    void (async () => {
      const deal = await apiGet<{
        company_id: string;
        company_name: string;
        primary_contact_id: string | null;
      }>(`/deals/${dealId}`);
      setCompany({ id: deal.company_id, label: deal.company_name });
      if (deal.primary_contact_id) setContactId(deal.primary_contact_id);
      const items = await apiGet<{
        items: {
          product_id: string | null;
          name: string;
          description: string | null;
          quantity: string;
          unit_price: string;
          discount_percent: string;
        }[];
      }>(`/deals/${dealId}/items`);
      if (items.items.length)
        setLines(
          items.items.map((it) => ({
            ...blankLine(),
            product_id: it.product_id ?? "",
            name: it.name,
            description: it.description ?? "",
            quantity: trimZeros(it.quantity),
            unit_price: trimZeros(it.unit_price),
            discount_type: it.discount_percent !== "0.0000" ? "percent" : "",
            discount_value: it.discount_percent !== "0.0000" ? trimZeros(it.discount_percent) : "",
          })),
        );
    })();
  }, [dealId, existing, isInvoice]);

  useEffect(() => {
    if (!companyId || existing || dealId) return;
    void apiGet<{ id: string; name: string }>(`/companies/${companyId}`).then((c) =>
      setCompany({ id: c.id, label: c.name }),
    );
  }, [companyId, existing, dealId]);

  useEffect(() => {
    if (!company) return setContacts([]);
    void apiGet<Contact[]>(`/contacts?company_id=${company.id}&limit=50`)
      .then(setContacts)
      .catch(() => setContacts([]));
  }, [company]);

  // Product lines (e.g. copied from a deal) take the product's unit, HSN/SAC and tax category.
  const productById = useMemo(() => new Map((products.data ?? []).map((p) => [p.id, p])), [products.data]);
  useEffect(() => {
    if (!productById.size) return;
    setLines((ls) => {
      let changed = false;
      const next = ls.map((l) => {
        const p = l.product_id ? productById.get(l.product_id) : undefined;
        if (!p || l.tax_category_id) return l;
        changed = true;
        return {
          ...l,
          tax_category_id: p.tax_category_id,
          unit: p.unit,
          hsn_sac: l.hsn_sac || (p.hsn_sac ?? ""),
        };
      });
      return changed ? next : ls;
    });
  }, [productById, lines]);

  // New documents start with the organization's default terms (and, for invoices, notes).
  const settings = useResource<{ default_terms: string | null; default_notes?: string | null }>(
    existing ? null : isInvoice ? "/settings/billing" : "/settings/sales",
  );
  useEffect(() => {
    const terms = settings.data?.default_terms;
    const notes = settings.data?.default_notes;
    if (terms) setForm((f) => (f.terms ? f : { ...f, terms }));
    if (notes) setForm((f) => (f.notes ? f : { ...f, notes }));
  }, [settings.data]);

  async function pickProduct(index: number, productId: string) {
    const p = productById.get(productId);
    if (!p) return updateLine(index, { product_id: "" });
    let price = p.selling_price;
    if (company) {
      try {
        price = (await apiGet<{ unit_price: string }>(`/products/${p.id}/price?company_id=${company.id}`))
          .unit_price;
      } catch {
        /* fall back to the selling price */
      }
    }
    updateLine(index, {
      product_id: p.id,
      name: p.name,
      description: p.description ?? "",
      hsn_sac: p.hsn_sac ?? "",
      unit: p.unit,
      unit_price: trimZeros(price),
      tax_category_id: p.tax_category_id,
      ...(p.discount_allowed ? {} : { discount_type: "", discount_value: "" }),
    });
  }

  function updateLine(index: number, patch: Partial<LineForm>) {
    setLines((ls) => ls.map((l, i) => (i === index ? { ...l, ...patch } : l)));
  }

  const payload = useMemo(
    () => ({
      company_id: company?.id,
      contact_id: contactId || null,
      ...(form.issue_date ? { issue_date: form.issue_date } : {}),
      ...(!isInvoice && form.valid_until ? { valid_until: form.valid_until } : {}),
      ...(isInvoice && form.due_date ? { due_date: form.due_date } : {}),
      ...(isInvoice ? { customer_po_number: form.customer_po_number.trim() || null } : {}),
      prices_include_tax: form.prices_include_tax,
      ...(form.supply_type ? { supply_type: form.supply_type } : {}),
      ...(form.place_of_supply ? { place_of_supply: form.place_of_supply } : {}),
      document_discount:
        form.discount_type && form.discount_value
          ? { type: form.discount_type, value: form.discount_value }
          : null,
      terms: form.terms.trim() || null,
      notes: form.notes.trim() || null,
      items: lines.map(linePayload),
    }),
    [company, contactId, form, lines, isInvoice],
  );

  // Live preview from the API, debounced; only when every line is complete enough to calculate.
  const complete =
    Boolean(company) &&
    lines.every(
      (l) =>
        DECIMAL.test(l.quantity.trim()) &&
        (l.product_id || (l.name.trim() && DECIMAL.test(l.unit_price.trim()) && l.tax_category_id)),
    );
  useEffect(() => {
    if (!complete) return setPreview(null);
    const t = setTimeout(() => {
      const { contact_id: _c, ...body } = payload;
      void apiPost<Preview>(`${base}/preview`, body)
        .then((p) => {
          setPreview(p);
          setPreviewError(null);
        })
        .catch((e) => {
          setPreview(null);
          setPreviewError(e instanceof ApiError ? e : null);
        });
    }, 350);
    return () => clearTimeout(t);
  }, [payload, complete, base]);

  async function save() {
    const saved = await run(() =>
      existing
        ? apiPatch<{ id: string }>(`${base}/${existing.id}`, payload)
        : apiPost<{ id: string }>(base, { ...payload, ...(dealId ? { deal_id: dealId } : {}) }),
    );
    if (saved) router.push(`${base}/${saved.id}`);
  }

  const lineErr = (i: number, f: string) =>
    fieldErrors[`items.${i}.${f}`] ?? previewError?.fieldErrors()[`items.${i}.${f}`];
  const activeTaxes = (taxes.data ?? []).filter((t) => !t.archived_at);

  return (
    <>
      {error ? <Alert>{error}</Alert> : null}
      <Panel title="Customer and dates">
        <div className={s.builderGrid}>
          <Field label="Customer" htmlFor="q-company" error={fieldErrors.company_id}>
            {existing?.deal_id || dealId ? (
              <Input id="q-company" value={company?.label ?? ""} readOnly />
            ) : (
              <RecordPicker
                id="q-company"
                endpoint="/companies"
                value={company}
                onChange={(c) => {
                  setCompany(c);
                  setContactId("");
                }}
                labelOf={(r) => String(r.name)}
                placeholder="Search customers"
              />
            )}
          </Field>
          <Field label="Contact" htmlFor="q-contact" error={fieldErrors.contact_id}>
            <Select
              id="q-contact"
              value={contactId}
              onChange={(e) => setContactId(e.target.value)}
              disabled={!company}
            >
              <option value="">No contact</option>
              {contacts.map((c) => (
                <option key={c.id} value={c.id}>
                  {fullName(c)}
                  {c.email ? ` (${c.email})` : ""}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Issue date" htmlFor="q-issue" hint="Defaults to today" error={fieldErrors.issue_date}>
            <Input
              id="q-issue"
              type="date"
              value={form.issue_date}
              onChange={(e) => set("issue_date", e.target.value)}
            />
          </Field>
          {isInvoice ? (
            <>
              <Field
                label="Due date"
                htmlFor="q-due"
                hint={
                  preview?.due_date
                    ? `Will be ${preview.due_date}`
                    : "Defaults from the payment terms in billing settings"
                }
                error={fieldErrors.due_date}
              >
                <Input
                  id="q-due"
                  type="date"
                  value={form.due_date}
                  onChange={(e) => set("due_date", e.target.value)}
                />
              </Field>
              <Field label="Customer PO number" htmlFor="q-po" error={fieldErrors.customer_po_number}>
                <Input
                  id="q-po"
                  value={form.customer_po_number}
                  onChange={(e) => set("customer_po_number", e.target.value)}
                />
              </Field>
            </>
          ) : (
            <Field
              label="Valid until"
              htmlFor="q-valid"
              hint={preview?.valid_until ? `Will be ${preview.valid_until}` : "Defaults from sales settings"}
              error={fieldErrors.valid_until}
            >
              <Input
                id="q-valid"
                type="date"
                value={form.valid_until}
                onChange={(e) => set("valid_until", e.target.value)}
              />
            </Field>
          )}
          <Field
            label="Place of supply"
            htmlFor="q-pos"
            hint={
              preview
                ? `Using ${placeOfSupplyLabel(preview.place_of_supply)}`
                : "Worked out from the customer"
            }
            error={fieldErrors.place_of_supply}
          >
            <Select
              id="q-pos"
              value={form.place_of_supply}
              onChange={(e) => set("place_of_supply", e.target.value)}
            >
              <option value="">Automatic</option>
              {STATES.map(([code, name]) => (
                <option key={code} value={code}>
                  {name} ({code})
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label="Supply type"
            htmlFor="q-supply"
            error={fieldErrors.supply_type ?? previewError?.fieldErrors().supply_type}
          >
            <Select
              id="q-supply"
              value={form.supply_type}
              onChange={(e) => set("supply_type", e.target.value)}
            >
              <option value="">Automatic</option>
              {SUPPLY_TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Prices" htmlFor="q-incl">
            <Select
              id="q-incl"
              value={form.prices_include_tax ? "incl" : "excl"}
              onChange={(e) => set("prices_include_tax", e.target.value === "incl")}
            >
              <option value="excl">Exclusive of tax</option>
              <option value="incl">Inclusive of tax</option>
            </Select>
          </Field>
        </div>
      </Panel>

      <Panel title="Products and services">
        <div style={{ overflowX: "auto" }}>
          <table className={s.lines} aria-label={isInvoice ? "Invoice lines" : "Quotation lines"}>
            <thead>
              <tr>
                <th style={{ minWidth: 170 }}>Product</th>
                <th style={{ minWidth: 200 }}>Description</th>
                <th style={{ width: 80 }}>Qty</th>
                <th style={{ width: 80 }}>Unit</th>
                <th style={{ width: 110 }}>Rate</th>
                <th style={{ width: 150 }}>Discount</th>
                <th style={{ width: 130 }}>Tax</th>
                <th style={{ width: 110 }} className={s.num}>
                  Amount
                </th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => {
                const product = l.product_id ? productById.get(l.product_id) : undefined;
                return (
                  <tr key={l.key}>
                    <td>
                      <Select
                        aria-label={`Line ${i + 1} product`}
                        value={l.product_id}
                        onChange={(e) => void pickProduct(i, e.target.value)}
                      >
                        <option value="">Custom line</option>
                        {(products.data ?? []).map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                            {p.sku ? ` · ${p.sku}` : ""}
                          </option>
                        ))}
                      </Select>
                      {lineErr(i, "product_id") ? (
                        <span className={s.lineError}>{lineErr(i, "product_id")}</span>
                      ) : null}
                    </td>
                    <td>
                      <Input
                        aria-label={`Line ${i + 1} name`}
                        value={l.name}
                        placeholder="Name"
                        onChange={(e) => updateLine(i, { name: e.target.value })}
                        invalid={Boolean(lineErr(i, "name"))}
                      />
                      <Input
                        aria-label={`Line ${i + 1} description`}
                        value={l.description}
                        placeholder="Description (optional)"
                        onChange={(e) => updateLine(i, { description: e.target.value })}
                        style={{ marginTop: 4 }}
                      />
                      <Input
                        aria-label={`Line ${i + 1} HSN/SAC`}
                        value={l.hsn_sac}
                        placeholder="HSN/SAC"
                        onChange={(e) => updateLine(i, { hsn_sac: e.target.value })}
                        style={{ marginTop: 4 }}
                        invalid={Boolean(lineErr(i, "hsn_sac"))}
                      />
                    </td>
                    <td>
                      <Input
                        aria-label={`Line ${i + 1} quantity`}
                        inputMode="decimal"
                        value={l.quantity}
                        onChange={(e) => updateLine(i, { quantity: e.target.value })}
                        invalid={Boolean(lineErr(i, "quantity"))}
                      />
                    </td>
                    <td>
                      <Select
                        aria-label={`Line ${i + 1} unit`}
                        value={l.unit}
                        onChange={(e) => updateLine(i, { unit: e.target.value })}
                      >
                        {[...new Set([l.unit, ...UNITS])].map((u) => (
                          <option key={u}>{u}</option>
                        ))}
                      </Select>
                    </td>
                    <td>
                      <Input
                        aria-label={`Line ${i + 1} rate`}
                        inputMode="decimal"
                        value={l.unit_price}
                        placeholder="0.00"
                        onChange={(e) => updateLine(i, { unit_price: e.target.value })}
                        invalid={Boolean(lineErr(i, "unit_price"))}
                      />
                    </td>
                    <td>
                      <div style={{ display: "flex", gap: 4 }}>
                        <Select
                          aria-label={`Line ${i + 1} discount type`}
                          value={l.discount_type}
                          disabled={product ? !product.discount_allowed : false}
                          onChange={(e) =>
                            updateLine(i, { discount_type: e.target.value as LineForm["discount_type"] })
                          }
                          style={{ width: 72, flex: "none" }}
                        >
                          <option value="">—</option>
                          <option value="percent">%</option>
                          <option value="amount">₹</option>
                        </Select>
                        <Input
                          aria-label={`Line ${i + 1} discount`}
                          inputMode="decimal"
                          value={l.discount_value}
                          disabled={!l.discount_type}
                          onChange={(e) => updateLine(i, { discount_value: e.target.value })}
                          invalid={Boolean(lineErr(i, "discount") ?? lineErr(i, "discount.value"))}
                        />
                      </div>
                      {lineErr(i, "discount") ? (
                        <span className={s.lineError}>{lineErr(i, "discount")}</span>
                      ) : null}
                    </td>
                    <td>
                      <Select
                        aria-label={`Line ${i + 1} tax`}
                        value={l.tax_category_id}
                        onChange={(e) => updateLine(i, { tax_category_id: e.target.value })}
                        invalid={Boolean(lineErr(i, "tax_category_id"))}
                      >
                        <option value="">Choose…</option>
                        {activeTaxes.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name}
                          </option>
                        ))}
                      </Select>
                    </td>
                    <td className={s.lineAmount}>
                      {preview?.lines[i] ? formatMoney(preview.lines[i]!.total) : "—"}
                    </td>
                    <td>
                      <Button
                        type="button"
                        variant="ghost"
                        aria-label={`Remove line ${i + 1}`}
                        disabled={lines.length === 1}
                        onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}
                      >
                        ×
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <Button type="button" onClick={() => setLines((ls) => [...ls, blankLine()])} style={{ marginTop: 8 }}>
          Add line
        </Button>

        <div className={s.builderFooter}>
          <div>
            <Field
              label="Document discount"
              htmlFor="q-ddisc"
              error={fieldErrors.document_discount ?? previewError?.fieldErrors().document_discount}
            >
              <div style={{ display: "flex", gap: 6 }}>
                <Select
                  id="q-ddisc"
                  value={form.discount_type}
                  onChange={(e) => set("discount_type", e.target.value as typeof form.discount_type)}
                  style={{ width: 120 }}
                >
                  <option value="">None</option>
                  <option value="percent">Percent</option>
                  <option value="amount">Amount (₹)</option>
                </Select>
                <Input
                  aria-label="Document discount value"
                  inputMode="decimal"
                  value={form.discount_value}
                  disabled={!form.discount_type}
                  onChange={(e) => set("discount_value", e.target.value)}
                />
              </div>
            </Field>
            <Field
              label="Terms and conditions"
              htmlFor="q-terms"
              hint={`Defaults from ${isInvoice ? "billing" : "sales"} settings`}
            >
              <Textarea
                id="q-terms"
                rows={4}
                value={form.terms}
                onChange={(e) => set("terms", e.target.value)}
              />
            </Field>
            <Field label="Notes to the customer" htmlFor="q-notes">
              <Textarea
                id="q-notes"
                rows={3}
                value={form.notes}
                onChange={(e) => set("notes", e.target.value)}
              />
            </Field>
          </div>
          <div>
            {previewError && !Object.keys(previewError.fieldErrors()).length ? (
              <Alert>{previewError.message}</Alert>
            ) : null}
            {previewError && Object.keys(previewError.fieldErrors()).length ? (
              <Alert tone="info">{previewError.message}</Alert>
            ) : null}
            {preview ? (
              <>
                <Totals
                  doc={{
                    currency: preview.totals.currency,
                    subtotal: preview.totals.subtotal,
                    discount_total: preview.totals.discountTotal,
                    taxable_total: preview.totals.taxableTotal,
                    tax_totals: preview.totals.taxTotals,
                    round_off: preview.totals.roundOff,
                    grand_total: preview.totals.grandTotal,
                  }}
                />
                {!preview.supplier_registered ? (
                  <p className="muted" style={{ fontSize: 13 }}>
                    No GST is charged: your organization has no active GST registration.
                  </p>
                ) : null}
              </>
            ) : (
              <p className="muted" style={{ fontSize: 13 }}>
                Totals appear once a customer is chosen and every line has a quantity, rate and tax.
              </p>
            )}
            <Button
              variant="primary"
              block
              onClick={() => void save()}
              loading={busy}
              disabled={!company}
              style={{ marginTop: 12 }}
            >
              {existing ? "Save draft" : isInvoice ? "Create draft invoice" : "Create draft quotation"}
            </Button>
          </div>
        </div>
      </Panel>
    </>
  );
}
