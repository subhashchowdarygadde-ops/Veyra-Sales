"use client";

import { useEffect, useState } from "react";
import { apiPatch } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useResource } from "@/lib/use-resource";
import { useSubmit } from "@/lib/use-submit";
import { Alert, Button, Field, Input, Loading, PageHeader, Panel, Select, Textarea } from "@/components/ui";

interface Settings {
  quotation_prefix: string;
  sales_order_prefix: string;
  quotation_validity_days: number;
  default_terms: string | null;
  round_off_to_rupee: boolean;
  sales_orders_enabled: boolean;
}

export default function SalesSettingsPage() {
  const { can } = useSession();
  const settings = useResource<Settings>("/settings/sales");
  const { run, busy, error, fieldErrors } = useSubmit();
  const [f, setF] = useState<Settings | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (settings.data) setF(settings.data);
  }, [settings.data]);
  if (!f) return settings.error ? <Alert>{settings.error.message}</Alert> : <Loading />;
  const manage = can("org:manage");
  return (
    <>
      <PageHeader
        title="Sales settings"
        description="Numbering, validity and defaults for quotations and sales orders."
      />
      {error ? <Alert>{error}</Alert> : null}
      {saved ? <Alert tone="success">Settings saved.</Alert> : null}
      <Panel title="Quotations and orders">
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
            gap: "0 16px",
          }}
        >
          <Field
            label="Quotation prefix"
            htmlFor="s-qp"
            hint="Numbers look like QT/26-27/00001"
            error={fieldErrors.quotation_prefix}
          >
            <Input
              id="s-qp"
              value={f.quotation_prefix}
              disabled={!manage}
              onChange={(e) => setF({ ...f, quotation_prefix: e.target.value.toUpperCase() })}
            />
          </Field>
          <Field label="Sales order prefix" htmlFor="s-sp" error={fieldErrors.sales_order_prefix}>
            <Input
              id="s-sp"
              value={f.sales_order_prefix}
              disabled={!manage}
              onChange={(e) => setF({ ...f, sales_order_prefix: e.target.value.toUpperCase() })}
            />
          </Field>
          <Field
            label="Quotation validity (days)"
            htmlFor="s-days"
            error={fieldErrors.quotation_validity_days}
          >
            <Input
              id="s-days"
              type="number"
              min={1}
              max={365}
              value={f.quotation_validity_days}
              disabled={!manage}
              onChange={(e) =>
                setF({ ...f, quotation_validity_days: Number.parseInt(e.target.value || "0", 10) })
              }
            />
          </Field>
          <Field label="Round off totals" htmlFor="s-round">
            <Select
              id="s-round"
              value={f.round_off_to_rupee ? "yes" : "no"}
              disabled={!manage}
              onChange={(e) => setF({ ...f, round_off_to_rupee: e.target.value === "yes" })}
            >
              <option value="yes">To the nearest rupee</option>
              <option value="no">No rounding</option>
            </Select>
          </Field>
          <Field label="Sales orders" htmlFor="s-so">
            <Select
              id="s-so"
              value={f.sales_orders_enabled ? "yes" : "no"}
              disabled={!manage}
              onChange={(e) => setF({ ...f, sales_orders_enabled: e.target.value === "yes" })}
            >
              <option value="yes">Create sales orders from accepted quotations</option>
              <option value="no">Turned off</option>
            </Select>
          </Field>
        </div>
        <Field
          label="Default terms and conditions"
          htmlFor="s-terms"
          hint="Added to new quotations; can be changed per quotation"
        >
          <Textarea
            id="s-terms"
            rows={5}
            value={f.default_terms ?? ""}
            disabled={!manage}
            onChange={(e) => setF({ ...f, default_terms: e.target.value })}
          />
        </Field>
        {manage ? (
          <Button
            variant="primary"
            loading={busy}
            onClick={() =>
              void run(() =>
                apiPatch<Settings>("/settings/sales", {
                  ...f,
                  default_terms: f.default_terms?.trim() || null,
                }),
              ).then((r) => {
                if (r) {
                  setF(r);
                  setSaved(true);
                }
              })
            }
          >
            Save settings
          </Button>
        ) : null}
      </Panel>
    </>
  );
}
