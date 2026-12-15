"use client";

import { useState } from "react";
import { apiPost } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { formatRate, type TaxCategory } from "@/lib/sales";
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
  Select,
  Table,
} from "@/components/ui";
import { crmStyles as s } from "@/components/crm/common";

const KIND: Record<TaxCategory["kind"], string> = {
  taxable: "Taxable",
  exempt: "Exempt",
  nil_rated: "Nil rated",
  non_gst: "Non-GST",
};

export default function TaxesPage() {
  const { can } = useSession();
  const cats = useResource<TaxCategory[]>("/tax-categories");
  const { run, busy, error, fieldErrors } = useSubmit();
  const [rateFor, setRateFor] = useState<TaxCategory | null>(null);
  const [creating, setCreating] = useState(false);
  const [f, setF] = useState({ name: "", kind: "taxable", gst_rate: "", cess_rate: "", effective_from: "" });
  const manage = can("tax:manage");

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
        description="GST rates are kept as dated data. A new rate applies to documents dated on or after its start date; documents already issued keep their rates."
        actions={
          manage ? (
            <Button
              variant="primary"
              onClick={() => (
                setF({ name: "", kind: "taxable", gst_rate: "", cess_rate: "", effective_from: "" }),
                setCreating(true)
              )}
            >
              New tax category
            </Button>
          ) : null
        }
      />
      <Alert tone="info">
        Defaults follow the GST rate structure in force from 22 September 2025 (5%, 18% and 40%, plus 0%,
        exempt, nil-rated and non-GST). Confirm the right category for each product with your tax adviser.
      </Alert>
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
              <th>Rate history</th>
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
              <td>{KIND[c.kind]}</td>
              <td>
                {c.kind === "taxable" ? formatRate(c.gst_rate) : "No GST"}
                {c.cess_rate && c.cess_rate !== "0.0000" ? ` + cess ${formatRate(c.cess_rate)}` : ""}
              </td>
              <td>
                {c.rates.map((r) => (
                  <span key={r.id} className={s.cellSub}>
                    {formatRate(r.gst_rate)} from {formatDate(r.effective_from)}
                    {r.effective_to ? ` to ${formatDate(r.effective_to)}` : ""}
                  </span>
                ))}
              </td>
              <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                {manage && c.kind === "taxable" && !c.archived_at ? (
                  <Button
                    variant="ghost"
                    onClick={() => (
                      setF({ ...f, gst_rate: "", cess_rate: "", effective_from: "" }),
                      setRateFor(c)
                    )}
                  >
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
      <Dialog
        open={rateFor !== null}
        title={`New rate for ${rateFor?.name ?? ""}`}
        onClose={() => setRateFor(null)}
      >
        {error ? <Alert>{error}</Alert> : null}
        <Field label="GST rate (%)" htmlFor="r-rate" error={fieldErrors.gst_rate}>
          <Input
            id="r-rate"
            inputMode="decimal"
            value={f.gst_rate}
            onChange={(e) => setF({ ...f, gst_rate: e.target.value })}
          />
        </Field>
        <Field label="Compensation cess (%)" htmlFor="r-cess" hint="Leave empty for none">
          <Input
            id="r-cess"
            inputMode="decimal"
            value={f.cess_rate}
            onChange={(e) => setF({ ...f, cess_rate: e.target.value })}
          />
        </Field>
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
                  gst_rate: f.gst_rate,
                  effective_from: f.effective_from,
                  ...(f.cess_rate ? { cess_rate: f.cess_rate } : {}),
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
          <Select id="t-kind" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>
            {Object.entries(KIND).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
        {f.kind === "taxable" ? (
          <>
            <Field label="GST rate (%)" htmlFor="t-rate" error={fieldErrors.gst_rate}>
              <Input
                id="t-rate"
                inputMode="decimal"
                value={f.gst_rate}
                onChange={(e) => setF({ ...f, gst_rate: e.target.value })}
              />
            </Field>
            <Field label="Effective from" htmlFor="t-from" hint="Defaults to 22 Sep 2025">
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
                  ...(f.kind === "taxable"
                    ? {
                        gst_rate: f.gst_rate,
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
