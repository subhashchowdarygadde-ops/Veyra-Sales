"use client";

import { useState, type FormEvent } from "react";
import { apiPost } from "@/lib/api";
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

interface Registration {
  id: string;
  gstin: string;
  state_code: string;
  legal_name: string;
  city: string;
  is_default: boolean;
  status: string;
}

const EMPTY = { gstin: "", legal_name: "", address_line1: "", address_line2: "", city: "", postal_code: "" };

export default function GstSettingsPage() {
  const { can } = useSession();
  const { data, loading, error: loadError, reload } = useResource<Registration[]>("/gst-registrations");
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const { busy, error, fieldErrors, run } = useSubmit();
  const manage = can("org:manage");

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const ok = await run(() =>
      apiPost("/gst-registrations", { ...form, address_line2: form.address_line2 || null }),
    );
    if (ok) {
      setOpen(false);
      setForm(EMPTY);
      await reload();
    }
  }
  async function makeDefault(id: string) {
    await run(() => apiPost(`/gst-registrations/${id}/make-default`));
    await reload();
  }
  const set = (k: keyof typeof EMPTY) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm({ ...form, [k]: e.target.value });

  return (
    <>
      <PageHeader
        title="GST registrations"
        description="Your GSTINs. Invoices are issued under one registration; its state decides CGST + SGST or IGST."
        actions={
          manage ? (
            <Button variant="primary" onClick={() => setOpen(true)}>
              Add GSTIN
            </Button>
          ) : null
        }
      />
      {loadError ? <Alert>{loadError.message}</Alert> : null}
      {loading ? (
        <Loading />
      ) : !data?.length ? (
        <EmptyState
          title="No GST registrations yet"
          body="Add your GSTIN so quotations and invoices carry the right tax details."
          action={
            manage ? (
              <Button variant="primary" onClick={() => setOpen(true)}>
                Add GSTIN
              </Button>
            ) : null
          }
        />
      ) : (
        <Table
          label="GST registrations"
          head={
            <tr>
              <th>GSTIN</th>
              <th>Legal name</th>
              <th>City</th>
              <th>State code</th>
              <th>Status</th>
              <th />
            </tr>
          }
        >
          {data.map((r) => (
            <tr key={r.id}>
              <td style={{ fontFamily: "var(--font-mono)" }}>{r.gstin}</td>
              <td>{r.legal_name}</td>
              <td>{r.city}</td>
              <td>{r.state_code}</td>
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
      <Dialog open={open} title="Add GST registration" onClose={() => setOpen(false)}>
        {error ? <Alert>{error}</Alert> : null}
        <form onSubmit={onSubmit} noValidate>
          <Field
            label="GSTIN"
            htmlFor="gstin"
            hint="15 characters. We check the format and checksum."
            error={fieldErrors.gstin}
          >
            <Input
              id="gstin"
              value={form.gstin}
              onChange={(e) => setForm({ ...form, gstin: e.target.value.toUpperCase() })}
              maxLength={15}
              invalid={!!fieldErrors.gstin}
            />
          </Field>
          <Field label="Legal name (as registered)" htmlFor="gst_legal" error={fieldErrors.legal_name}>
            <Input id="gst_legal" value={form.legal_name} onChange={set("legal_name")} />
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
            <Field label="PIN code" htmlFor="pin" error={fieldErrors.postal_code}>
              <Input
                id="pin"
                value={form.postal_code}
                onChange={set("postal_code")}
                inputMode="numeric"
                maxLength={6}
              />
            </Field>
          </Row>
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
