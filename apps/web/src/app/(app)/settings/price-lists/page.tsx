"use client";

import { useState } from "react";
import { apiGet, apiPatch, apiPost, apiPut } from "@/lib/api";
import { formatMoney } from "@/lib/format";
import type { PriceList, Product } from "@/lib/sales";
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
  Select,
  Table,
} from "@/components/ui";
import { CurrencySelect } from "@/components/geo/fields";
import { crmStyles as s } from "@/components/crm/common";

export default function PriceListsPage() {
  const { can } = useSession();
  const lists = useResource<PriceList[]>("/price-lists");
  const products = useResource<Product[]>("/products?active=true&limit=100");
  const { run, busy, error, fieldErrors } = useSubmit();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [currency, setCurrency] = useState("");
  const [editing, setEditing] = useState<PriceList | null>(null);
  const [rows, setRows] = useState<{ product_id: string; unit_price: string }[]>([]);
  const manage = can("product:write");

  async function openList(id: string) {
    const pl = await apiGet<PriceList>(`/price-lists/${id}`);
    setRows(
      (pl.items ?? []).map((i) => ({
        product_id: i.product_id,
        unit_price: i.unit_price.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, ""),
      })),
    );
    setEditing(pl);
  }

  return (
    <>
      <PageHeader
        title="Price lists"
        description="Customer-specific prices. Assign a list to a company on its record; its prices replace the selling price on new quotation lines."
        actions={
          manage ? (
            <Button variant="primary" onClick={() => (setName(""), setCurrency(""), setCreating(true))}>
              New price list
            </Button>
          ) : null
        }
      />
      {lists.error ? <Alert>{lists.error.message}</Alert> : null}
      {lists.loading && !lists.data ? (
        <Loading />
      ) : !lists.data?.length ? (
        <EmptyState
          title="No price lists"
          body="Create a list such as Distributor or Enterprise, add the prices that differ, and assign it to companies."
        />
      ) : (
        <Table
          label="Price lists"
          head={
            <tr>
              <th>Name</th>
              <th>Currency</th>
              <th>Products</th>
              <th>Companies</th>
              <th />
            </tr>
          }
        >
          {lists.data.map((l) => (
            <tr key={l.id}>
              <td>
                <span className={s.cellMain}>{l.name}</span> {l.archived_at ? <Badge>Archived</Badge> : null}
              </td>
              <td>{l.currency}</td>
              <td>{l.item_count}</td>
              <td>{l.company_count}</td>
              <td style={{ textAlign: "right" }}>
                <Button variant="ghost" onClick={() => void openList(l.id)}>
                  {manage ? "Edit prices" : "View"}
                </Button>
                {manage ? (
                  <Button
                    variant="ghost"
                    onClick={() =>
                      void run(() => apiPatch(`/price-lists/${l.id}`, { archived: !l.archived_at })).then(
                        () => lists.reload(),
                      )
                    }
                  >
                    {l.archived_at ? "Restore" : "Archive"}
                  </Button>
                ) : null}
              </td>
            </tr>
          ))}
        </Table>
      )}
      <Dialog open={creating} title="New price list" onClose={() => setCreating(false)}>
        {error ? <Alert>{error}</Alert> : null}
        <Field label="Name" htmlFor="pl-name" error={fieldErrors.name}>
          <Input id="pl-name" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field
          label="Currency"
          htmlFor="pl-currency"
          hint="Customers billed in this currency get these prices"
          error={fieldErrors.currency}
        >
          <CurrencySelect
            id="pl-currency"
            value={currency}
            onChange={setCurrency}
            emptyLabel="Organization currency"
          />
        </Field>
        <Actions>
          <Button onClick={() => setCreating(false)}>Cancel</Button>
          <Button
            variant="primary"
            loading={busy}
            onClick={() =>
              void run(() =>
                apiPost<{ id: string }>("/price-lists", { name, ...(currency ? { currency } : {}) }),
              ).then(async (r) => {
                if (!r) return;
                setCreating(false);
                await lists.reload();
                await openList(r.id);
              })
            }
          >
            Create
          </Button>
        </Actions>
      </Dialog>
      <Dialog open={editing !== null} title={editing?.name ?? ""} onClose={() => setEditing(null)} wide>
        {error ? <Alert>{error}</Alert> : null}
        {editing?.companies?.length ? (
          <p className="muted" style={{ fontSize: 13 }}>
            Used by {editing.companies.map((c) => c.name).join(", ")}.
          </p>
        ) : null}
        <Table
          label="Prices"
          head={
            <tr>
              <th>Product</th>
              <th>Selling price</th>
              <th>List price ({editing?.currency})</th>
              <th />
            </tr>
          }
        >
          {rows.map((r, i) => {
            const p = products.data?.find((x) => x.id === r.product_id);
            return (
              <tr key={i}>
                <td>
                  <Select
                    aria-label={`Row ${i + 1} product`}
                    value={r.product_id}
                    disabled={!manage}
                    onChange={(e) =>
                      setRows(rows.map((x, j) => (j === i ? { ...x, product_id: e.target.value } : x)))
                    }
                  >
                    <option value="">Choose…</option>
                    {(products.data ?? []).map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                  </Select>
                </td>
                <td>{p ? formatMoney(p.selling_price, p.currency) : "—"}</td>
                <td>
                  <Input
                    aria-label={`Row ${i + 1} price`}
                    inputMode="decimal"
                    value={r.unit_price}
                    disabled={!manage}
                    onChange={(e) =>
                      setRows(rows.map((x, j) => (j === i ? { ...x, unit_price: e.target.value } : x)))
                    }
                    invalid={Boolean(fieldErrors[`items.${i}.unit_price`])}
                  />
                </td>
                <td>
                  {manage ? (
                    <Button
                      variant="ghost"
                      aria-label={`Remove row ${i + 1}`}
                      onClick={() => setRows(rows.filter((_, j) => j !== i))}
                    >
                      ×
                    </Button>
                  ) : null}
                </td>
              </tr>
            );
          })}
        </Table>
        {manage ? (
          <Actions>
            <Button onClick={() => setRows([...rows, { product_id: "", unit_price: "" }])}>
              Add product
            </Button>
            <span style={{ flex: 1 }} />
            <Button onClick={() => setEditing(null)}>Close</Button>
            <Button
              variant="primary"
              loading={busy}
              onClick={() =>
                void run(() =>
                  apiPut(`/price-lists/${editing!.id}/items`, { items: rows.filter((r) => r.product_id) }),
                ).then(async (r) => {
                  if (!r) return;
                  setEditing(null);
                  await lists.reload();
                })
              }
            >
              Save prices
            </Button>
          </Actions>
        ) : null}
      </Dialog>
    </>
  );
}
