"use client";

import { TAX_ID_TYPES } from "@veyra-sales/country-packs";
import { useState, type FormEvent } from "react";
import { apiPost } from "@/lib/api";
import { regionLabel } from "@/lib/crm";
import { useSession } from "@/lib/session";
import { useResource } from "@/lib/use-resource";
import { useSubmit } from "@/lib/use-submit";
import {
  Actions,
  Alert,
  Badge,
  Button,
  Dialog,
  EmptyState,
  Field,
  Input,
  Loading,
  PageHeader,
  Row,
  Table,
} from "@/components/ui";
import { RegionInput, postalFieldLabel, regionFieldLabel } from "@/components/geo/fields";

interface Registration {
  id: string;
  country: string;
  tax_id_type: string;
  tax_id: string;
  tax_id_label: string;
  region_code: string | null;
  legal_name: string;
  trade_name: string | null;
  city: string;
  is_default: boolean;
  status: string;
}

const EMPTY = {
  tax_id: "",
  region_code: "",
  legal_name: "",
  trade_name: "",
  address_line1: "",
  address_line2: "",
  city: "",
  postal_code: "",
};

/**
 * The organization's tax registrations (GSTIN, TRN, VAT number, sales tax permit). Documents are
 * issued under the default registration; without one, no tax is charged.
 */
export default function TaxRegistrationsPage() {
  const { can, org, pack } = useSession();
  const country = org?.country ?? "IN";
  const idType = pack.registrationIdType;
  const idLabel = idType ? TAX_ID_TYPES[idType].label : "Tax registration number";
  const example = idType ? TAX_ID_TYPES[idType].example : "";
  const { data, loading, error: loadError, reload } = useResource<Registration[]>("/tax-registrations");
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const { busy, error, fieldErrors, run } = useSubmit();
  const manage = can("org:manage");
  // An Indian GSTIN carries its state; elsewhere the region is entered when the country has a list.
  const askRegion = country !== "IN" && pack.address.regions !== null;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const ok = await run(() =>
      apiPost("/tax-registrations", {
        tax_id: form.tax_id,
        legal_name: form.legal_name,
        address_line1: form.address_line1,
        city: form.city,
        address_line2: form.address_line2 || null,
        trade_name: form.trade_name || null,
        postal_code: form.postal_code || null,
        ...(askRegion && form.region_code ? { region_code: form.region_code } : {}),
      }),
    );
    if (ok) {
      setOpen(false);
      setForm(EMPTY);
      await reload();
    }
  }
  async function makeDefault(id: string) {
    await run(() => apiPost(`/tax-registrations/${id}/make-default`));
    await reload();
  }
  const set = (k: keyof typeof EMPTY) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm({ ...form, [k]: e.target.value });

  if (org?.tax_regime === "none")
    return (
      <>
        <PageHeader title="Tax registration" />
        <Alert tone="info">
          Your organization is set up as not registered for tax, so documents carry no tax. Change the tax
          setting in Organization settings if you register.
        </Alert>
      </>
    );

  return (
    <>
      <PageHeader
        title="Tax registrations"
        description={
          country === "IN"
            ? "Your GSTINs. Invoices are issued under one registration; its state decides CGST + SGST or IGST."
            : `Your ${idLabel}. It is printed on quotations and invoices; without it no ${pack.taxLabel} is charged.`
        }
        actions={
          manage ? (
            <Button variant="primary" onClick={() => setOpen(true)}>
              Add {idLabel}
            </Button>
          ) : null
        }
      />
      {loadError ? <Alert>{loadError.message}</Alert> : null}
      {loading ? (
        <Loading />
      ) : !data?.length ? (
        <EmptyState
          title="No tax registration yet"
          body={`Add your ${idLabel} so quotations and invoices carry the right tax details.`}
          action={
            manage ? (
              <Button variant="primary" onClick={() => setOpen(true)}>
                Add {idLabel}
              </Button>
            ) : null
          }
        />
      ) : (
        <Table
          label="Tax registrations"
          head={
            <tr>
              <th>Number</th>
              <th>Legal name</th>
              <th>City</th>
              <th>{regionFieldLabel(country)}</th>
              <th>Status</th>
              <th />
            </tr>
          }
        >
          {data.map((r) => (
            <tr key={r.id}>
              <td style={{ fontFamily: "var(--font-mono)" }}>
                {r.tax_id}
                <span className="muted" style={{ display: "block", fontFamily: "inherit", fontSize: 12 }}>
                  {r.tax_id_label}
                </span>
              </td>
              <td>{r.legal_name}</td>
              <td>{r.city}</td>
              <td>{regionLabel(r.country, r.region_code) ?? "—"}</td>
              <td>{r.is_default ? <Badge tone="accent">Default</Badge> : <Badge>{r.status}</Badge>}</td>
              <td style={{ textAlign: "right" }}>
                {manage && !r.is_default ? (
                  <Button variant="ghost" onClick={() => void makeDefault(r.id)}>
                    Make default
                  </Button>
                ) : null}
              </td>
            </tr>
          ))}
        </Table>
      )}
      <Dialog open={open} title={`Add ${idLabel}`} onClose={() => setOpen(false)}>
        {error ? <Alert>{error}</Alert> : null}
        <form onSubmit={onSubmit} noValidate>
          <Field
            label={idLabel}
            htmlFor="tax_id"
            hint={
              country === "IN"
                ? "15 characters. We check the format and checksum."
                : example
                  ? `For example ${example}. We check the format.`
                  : undefined
            }
            error={fieldErrors.tax_id}
          >
            <Input
              id="tax_id"
              value={form.tax_id}
              onChange={(e) => setForm({ ...form, tax_id: e.target.value.toUpperCase() })}
              maxLength={40}
              invalid={!!fieldErrors.tax_id}
            />
          </Field>
          <Field label="Legal name (as registered)" htmlFor="gst_legal" error={fieldErrors.legal_name}>
            <Input id="gst_legal" value={form.legal_name} onChange={set("legal_name")} />
          </Field>
          <Field label="Trade name (optional)" htmlFor="trade" error={fieldErrors.trade_name}>
            <Input id="trade" value={form.trade_name} onChange={set("trade_name")} />
          </Field>
          <Field label="Address" htmlFor="addr1" error={fieldErrors.address_line1}>
            <Input id="addr1" value={form.address_line1} onChange={set("address_line1")} />
          </Field>
          <Field label="Address line 2" htmlFor="addr2">
            <Input id="addr2" value={form.address_line2} onChange={set("address_line2")} />
          </Field>
          <Row>
            <Field label="City" htmlFor="city" error={fieldErrors.city}>
              <Input id="city" value={form.city} onChange={set("city")} />
            </Field>
            <Field label={postalFieldLabel(country)} htmlFor="pin" error={fieldErrors.postal_code}>
              <Input id="pin" value={form.postal_code} onChange={set("postal_code")} maxLength={12} />
            </Field>
          </Row>
          {askRegion ? (
            <Field label={regionFieldLabel(country)} htmlFor="reg_region" error={fieldErrors.region_code}>
              <RegionInput
                id="reg_region"
                country={country}
                value={form.region_code}
                onChange={(v) => setForm({ ...form, region_code: v })}
              />
            </Field>
          ) : null}
          <Actions>
            <Button type="button" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={busy}>
              Add registration
            </Button>
          </Actions>
        </form>
      </Dialog>
    </>
  );
}
