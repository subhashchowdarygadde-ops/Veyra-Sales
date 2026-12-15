"use client";

import { useState } from "react";
import { apiPost } from "@/lib/api";
import { formatDate } from "@/lib/format";
import {
  TAX_KINDS,
  componentsLabel,
  formatRate,
  type SalesTaxRate,
  type TaxCategory,
  type TaxComponent,
  type TaxKind,
} from "@/lib/sales";
import { useSession } from "@/lib/session";
import { useResource } from "@/lib/use-resource";
import { useSubmit } from "@/lib/use-submit";
import {
  Actions,
  Alert,
  Badge,
  Button,
  Dialog,
  Field,
  Input,
  Loading,
  PageHeader,
  Panel,
  Select,
  Table,
} from "@/components/ui";
import { RegionInput, regionFieldLabel } from "@/components/geo/fields";
import { crmStyles as s } from "@/components/crm/common";

const KIND_LABEL = Object.fromEntries(TAX_KINDS.map((k) => [k.value, k.label])) as Record<TaxKind, string>;

/**
 * Tax categories of the organization's regime. Rates are dated data: a new rate applies to
 * documents dated on or after its start; issued documents keep the rates they were issued with.
 * India GST: one GST rate (split into CGST+SGST or IGST per document) and optional cess.
 * VAT: one VAT rate. US sales tax: categories only say taxable or not; the percentage comes from
 * the jurisdiction rates further down.
 */
export default function TaxesPage() {
  const { can, org, pack } = useSession();
  const regime = org?.tax_regime ?? "in_gst";
  const label = pack.taxLabel;
  const cats = useResource<TaxCategory[]>("/tax-categories");
  const { run, busy, error, fieldErrors } = useSubmit();
  const [rateFor, setRateFor] = useState<TaxCategory | null>(null);
  const [creating, setCreating] = useState(false);
  const blank = { name: "", kind: "taxable" as TaxKind, rate: "", cess_rate: "", effective_from: "" };
  const [f, setF] = useState(blank);
  const manage = can("tax:manage");
  const ratesOnCategories = regime === "in_gst" || regime === "vat";
  const primaryCode = regime === "in_gst" ? "GST" : "VAT";
  const rateError = fieldErrors["components.0.rate"] ?? fieldErrors.components;

  function components(): TaxComponent[] {
    const out: TaxComponent[] = [{ code: primaryCode, rate: f.rate.trim() }];
    if (regime === "in_gst" && f.cess_rate.trim()) out.push({ code: "CESS", rate: f.cess_rate.trim() });
    return out;
  }

  async function act(fn: () => Promise<unknown>) {
    if ((await run(fn)) !== undefined) {
      setRateFor(null);
      setCreating(false);
      await cats.reload();
    }
  }

  return (
    <>
      <PageHeader
        title="Tax categories"
        description={
          regime === "none"
            ? "Your organization does not charge tax. Categories are kept for reporting only."
            : `${label} rates are kept as dated data. A new rate applies to documents dated on or after its start date; documents already issued keep their rates.`
        }
        actions={
          manage && regime !== "none" ? (
            <Button variant="primary" onClick={() => (setF(blank), setCreating(true))}>
              New tax category
            </Button>
          ) : null
        }
      />
      <Alert tone="info">{REGIME_NOTE[regime]}</Alert>
      {cats.error ? <Alert>{cats.error.message}</Alert> : null}
      {cats.loading && !cats.data ? (
        <Loading />
      ) : (
        <Table
          label="Tax categories"
          head={
            <tr>
              <th>Name</th>
              <th>Kind</th>
              <th>Current rate</th>
              {ratesOnCategories ? <th>Rate history</th> : null}
              <th />
            </tr>
          }
        >
          {cats.data?.map((c) => (
            <tr key={c.id}>
              <td>
                <span className={s.cellMain}>{c.name}</span> {c.archived_at ? <Badge>Archived</Badge> : null}
                <span className={s.cellSub}>{c.description ?? ""}</span>
              </td>
              <td>{KIND_LABEL[c.kind]}</td>
              <td>
                {c.kind !== "taxable" && !c.components?.length
                  ? `No ${label}`
                  : regime === "us_sales_tax"
                    ? "Document's sales tax rate"
                    : componentsLabel(c.components)}
              </td>
              {ratesOnCategories ? (
                <td>
                  {c.rates.map((r) => (
                    <span key={r.id} className={s.cellSub}>
                      {componentsLabel(r.components)} from {formatDate(r.effective_from)}
                      {r.effective_to ? ` to ${formatDate(r.effective_to)}` : ""}
                    </span>
                  ))}
                </td>
              ) : null}
              <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                {manage && ratesOnCategories && c.kind === "taxable" && !c.archived_at ? (
                  <Button variant="ghost" onClick={() => (setF({ ...blank, name: c.name }), setRateFor(c))}>
                    Change rate
                  </Button>
                ) : null}
                {manage ? (
                  <Button
                    variant="ghost"
                    onClick={() =>
                      void act(() =>
                        apiPost(`/tax-categories/${c.id}/${c.archived_at ? "restore" : "archive"}`),
                      )
                    }
                  >
                    {c.archived_at ? "Restore" : "Archive"}
                  </Button>
                ) : null}
              </td>
            </tr>
          ))}
        </Table>
      )}
      {regime === "us_sales_tax" ? <SalesTaxRates manage={manage} country={org?.country ?? "US"} /> : null}
      <Dialog
        open={rateFor !== null}
        title={`New rate for ${rateFor?.name ?? ""}`}
        onClose={() => setRateFor(null)}
      >
        {error ? <Alert>{error}</Alert> : null}
        <RateFields
          regime={regime}
          f={f}
          onChange={(patch) => setF({ ...f, ...patch })}
          rateError={rateError}
          label={label}
        />
        <Field label="Effective from" htmlFor="r-from" error={fieldErrors.effective_from}>
          <Input
            id="r-from"
            type="date"
            value={f.effective_from}
            onChange={(e) => setF({ ...f, effective_from: e.target.value })}
          />
        </Field>
        <Actions>
          <Button onClick={() => setRateFor(null)}>Cancel</Button>
          <Button
            variant="primary"
            loading={busy}
            onClick={() =>
              void act(() =>
                apiPost(`/tax-categories/${rateFor!.id}/rates`, {
                  components: components(),
                  effective_from: f.effective_from,
                }),
              )
            }
          >
            Add rate
          </Button>
        </Actions>
      </Dialog>
      <Dialog open={creating} title="New tax category" onClose={() => setCreating(false)}>
        {error ? <Alert>{error}</Alert> : null}
        <Field label="Name" htmlFor="t-name" error={fieldErrors.name}>
          <Input id="t-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <Field label="Kind" htmlFor="t-kind">
          <Select
            id="t-kind"
            value={f.kind}
            onChange={(e) => setF({ ...f, kind: e.target.value as TaxKind })}
          >
            {TAX_KINDS.map((k) => (
              <option key={k.value} value={k.value}>
                {k.label}
              </option>
            ))}
          </Select>
        </Field>
        {f.kind === "taxable" && ratesOnCategories ? (
          <>
            <RateFields
              regime={regime}
              f={f}
              onChange={(patch) => setF({ ...f, ...patch })}
              rateError={rateError}
              label={label}
            />
            <Field label="Effective from" htmlFor="t-from" hint="Defaults to the date rates took effect">
              <Input
                id="t-from"
                type="date"
                value={f.effective_from}
                onChange={(e) => setF({ ...f, effective_from: e.target.value })}
              />
            </Field>
          </>
        ) : null}
        <Actions>
          <Button onClick={() => setCreating(false)}>Cancel</Button>
          <Button
            variant="primary"
            loading={busy}
            onClick={() =>
              void act(() =>
                apiPost("/tax-categories", {
                  name: f.name,
                  kind: f.kind,
                  ...(f.kind === "taxable" && ratesOnCategories
                    ? {
                        components: components(),
                        ...(f.effective_from ? { effective_from: f.effective_from } : {}),
                      }
                    : {}),
                }),
              )
            }
          >
            Create
          </Button>
        </Actions>
      </Dialog>
    </>
  );
}

const REGIME_NOTE: Record<string, string> = {
  in_gst:
    "Defaults follow the GST rate structure in force from 22 September 2025 (5%, 18% and 40%, plus 0%, exempt, nil-rated and non-GST). Confirm the right category for each product with your tax adviser.",
  vat: "Defaults follow your country's standard, reduced and zero VAT rates. Confirm the right category for each product with your tax adviser.",
  us_sales_tax:
    "Sales tax is charged at the rate of the jurisdiction you collect for, chosen on each document. VEYRA Sales does not look rates up automatically: enter the rates you are registered to collect below, and confirm them with your tax adviser.",
  none: "Your organization is set up as not registered for tax, so no tax is added to documents.",
};

function RateFields({
  regime,
  f,
  onChange,
  rateError,
  label,
}: {
  regime: string;
  f: { rate: string; cess_rate: string };
  onChange: (patch: { rate?: string; cess_rate?: string }) => void;
  rateError: string | undefined;
  label: string;
}) {
  return (
    <>
      <Field label={`${label} rate (%)`} htmlFor="r-rate" error={rateError}>
        <Input
          id="r-rate"
          inputMode="decimal"
          value={f.rate}
          onChange={(e) => onChange({ rate: e.target.value })}
        />
      </Field>
      {regime === "in_gst" ? (
        <Field label="Compensation cess (%)" htmlFor="r-cess" hint="Leave empty for none">
          <Input
            id="r-cess"
            inputMode="decimal"
            value={f.cess_rate}
            onChange={(e) => onChange({ cess_rate: e.target.value })}
          />
        </Field>
      ) : null}
    </>
  );
}

const JURISDICTION_CODES = ["STATE", "COUNTY", "CITY", "DISTRICT"] as const;

/** US sales tax: one rate per jurisdiction (state plus local parts); one is the default. */
function SalesTaxRates({ manage, country }: { manage: boolean; country: string }) {
  const rates = useResource<SalesTaxRate[]>("/sales-tax-rates");
  const { run, busy, error, fieldErrors } = useSubmit();
  const [open, setOpen] = useState(false);
  const blank = {
    name: "",
    region_code: "",
    STATE: "",
    COUNTY: "",
    CITY: "",
    DISTRICT: "",
    is_default: false,
  };
  const [f, setF] = useState(blank);
  async function act(fn: () => Promise<unknown>) {
    if ((await run(fn)) !== undefined) {
      setOpen(false);
      await rates.reload();
    }
  }
  return (
    <Panel
      title="Sales tax rates"
      actions={
        manage ? (
          <Button onClick={() => (setF(blank), setOpen(true))} variant="primary">
            Add rate
          </Button>
        ) : null
      }
    >
      {rates.error ? <Alert>{rates.error.message}</Alert> : null}
      {rates.data?.length ? (
        <Table
          label="Sales tax rates"
          head={
            <tr>
              <th>Jurisdiction</th>
              <th>Components</th>
              <th>Total</th>
              <th />
            </tr>
          }
        >
          {rates.data.map((r) => (
            <tr key={r.id}>
              <td>
                <span className={s.cellMain}>{r.name}</span>{" "}
                {r.is_default ? <Badge tone="info">Default</Badge> : null}
                {r.region_code ? <span className={s.cellSub}>{r.region_code}</span> : null}
              </td>
              <td>{componentsLabel(r.components)}</td>
              <td>{formatRate(r.total_rate)}</td>
              <td style={{ textAlign: "right" }}>
                {manage && !r.is_default ? (
                  <Button
                    variant="ghost"
                    onClick={() => void act(() => apiPost(`/sales-tax-rates/${r.id}/make-default`))}
                  >
                    Make default
                  </Button>
                ) : null}
              </td>
            </tr>
          ))}
        </Table>
      ) : (
        <p className="muted" style={{ margin: 0, fontSize: 13 }}>
          No rates yet. Add the rate of each state or local jurisdiction you collect sales tax for.
        </p>
      )}
      <Dialog open={open} title="Add sales tax rate" onClose={() => setOpen(false)}>
        {error ? <Alert>{error}</Alert> : null}
        <Field label="Name" htmlFor="st-name" hint="e.g. San Francisco, CA" error={fieldErrors.name}>
          <Input id="st-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <Field label={regionFieldLabel(country)} htmlFor="st-region" error={fieldErrors.region_code}>
          <RegionInput
            id="st-region"
            country={country}
            value={f.region_code}
            onChange={(v) => setF({ ...f, region_code: v })}
          />
        </Field>
        {JURISDICTION_CODES.map((code) => (
          <Field
            key={code}
            label={`${code.charAt(0)}${code.slice(1).toLowerCase()} rate (%)`}
            htmlFor={`st-${code}`}
            hint={code === "STATE" ? undefined : "Leave empty if none"}
          >
            <Input
              id={`st-${code}`}
              inputMode="decimal"
              value={f[code]}
              onChange={(e) => setF({ ...f, [code]: e.target.value })}
            />
          </Field>
        ))}
        <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13, marginBottom: 12 }}>
          <input
            type="checkbox"
            checked={f.is_default}
            onChange={(e) => setF({ ...f, is_default: e.target.checked })}
          />
          Use as the default rate on new documents
        </label>
        <Actions>
          <Button onClick={() => setOpen(false)}>Cancel</Button>
          <Button
            variant="primary"
            loading={busy}
            onClick={() =>
              void act(() =>
                apiPost("/sales-tax-rates", {
                  name: f.name,
                  region_code: f.region_code || null,
                  components: JURISDICTION_CODES.filter((c) => f[c].trim()).map((code) => ({
                    code,
                    rate: f[code].trim(),
                  })),
                  is_default: f.is_default,
                }),
              )
            }
          >
            Save rate
          </Button>
        </Actions>
      </Dialog>
    </Panel>
  );
}
