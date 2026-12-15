"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { apiPut } from "@/lib/api";
import { formatDate, formatMoney } from "@/lib/format";
import { QUOTATION_STATUS, formatQty, type Product, type Quotation } from "@/lib/sales";
import { useSession } from "@/lib/session";
import { useResource } from "@/lib/use-resource";
import { useSubmit } from "@/lib/use-submit";
import { Actions, Alert, Badge, Button, ButtonLink, Input, Panel, Select } from "@/components/ui";
import s from "./sales.module.css";

interface DealItem {
  id: string;
  product_id: string | null;
  name: string;
  quantity: string;
  unit_price: string;
  discount_percent: string;
  amount: string;
}

const trim = (v: string) => (v.includes(".") ? v.replace(/0+$/, "").replace(/\.$/, "") : v);

/** Products on a deal (value before tax) and the deal's quotations. */
export function DealProducts({
  dealId,
  open,
  onValueChange,
}: {
  dealId: string;
  open: boolean;
  onValueChange: () => void;
}) {
  const { can } = useSession();
  const items = useResource<{ items: DealItem[]; value: string; currency: string }>(`/deals/${dealId}/items`);
  const quotes = useResource<Quotation[]>(`/quotations?deal_id=${dealId}&limit=20`);
  const products = useResource<Product[]>(can("product:read") ? "/products?active=true&limit=100" : null);
  const [editing, setEditing] = useState(false);
  const [rows, setRows] = useState<
    { product_id: string; quantity: string; unit_price: string; discount_percent: string }[]
  >([]);
  const { run, busy, error, fieldErrors } = useSubmit();
  const canEdit = open && can("deal:write");

  useEffect(() => {
    if (items.data && !editing)
      setRows(
        items.data.items.map((i) => ({
          product_id: i.product_id ?? "",
          quantity: trim(i.quantity),
          unit_price: trim(i.unit_price),
          discount_percent: trim(i.discount_percent),
        })),
      );
  }, [items.data, editing]);

  async function save() {
    const ok = await run(() =>
      apiPut(`/deals/${dealId}/items`, {
        items: rows
          .filter((r) => r.product_id)
          .map((r) => ({
            product_id: r.product_id,
            quantity: r.quantity,
            ...(r.unit_price ? { unit_price: r.unit_price } : {}),
            discount_percent: r.discount_percent || "0",
          })),
      }),
    );
    if (ok) {
      setEditing(false);
      await items.reload();
      onValueChange();
    }
  }

  return (
    <>
      <Panel
        title="Products"
        actions={
          canEdit && !editing ? (
            <Button variant="ghost" onClick={() => setEditing(true)}>
              {items.data?.items.length ? "Edit products" : "Add products"}
            </Button>
          ) : null
        }
      >
        {error ? <Alert>{error}</Alert> : null}
        {editing ? (
          <>
            <table className={s.lines} aria-label="Deal products">
              <thead>
                <tr>
                  <th>Product</th>
                  <th style={{ width: 80 }}>Qty</th>
                  <th style={{ width: 110 }}>Rate</th>
                  <th style={{ width: 80 }}>Disc %</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i}>
                    <td>
                      <Select
                        aria-label={`Deal product ${i + 1}`}
                        value={r.product_id}
                        onChange={(e) =>
                          setRows(
                            rows.map((x, j) =>
                              j === i ? { ...x, product_id: e.target.value, unit_price: "" } : x,
                            ),
                          )
                        }
                      >
                        <option value="">Choose…</option>
                        {(products.data ?? []).map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </Select>
                    </td>
                    <td>
                      <Input
                        aria-label={`Deal product ${i + 1} quantity`}
                        inputMode="decimal"
                        value={r.quantity}
                        onChange={(e) =>
                          setRows(rows.map((x, j) => (j === i ? { ...x, quantity: e.target.value } : x)))
                        }
                        invalid={Boolean(fieldErrors[`items.${i}.quantity`])}
                      />
                    </td>
                    <td>
                      <Input
                        aria-label={`Deal product ${i + 1} rate`}
                        inputMode="decimal"
                        placeholder="Price list"
                        value={r.unit_price}
                        onChange={(e) =>
                          setRows(rows.map((x, j) => (j === i ? { ...x, unit_price: e.target.value } : x)))
                        }
                      />
                    </td>
                    <td>
                      <Input
                        aria-label={`Deal product ${i + 1} discount`}
                        inputMode="decimal"
                        value={r.discount_percent}
                        onChange={(e) =>
                          setRows(
                            rows.map((x, j) => (j === i ? { ...x, discount_percent: e.target.value } : x)),
                          )
                        }
                        invalid={Boolean(fieldErrors[`items.${i}.discount_percent`])}
                      />
                    </td>
                    <td>
                      <Button
                        variant="ghost"
                        aria-label={`Remove deal product ${i + 1}`}
                        onClick={() => setRows(rows.filter((_, j) => j !== i))}
                      >
                        ×
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <Actions>
              <Button
                onClick={() =>
                  setRows([...rows, { product_id: "", quantity: "1", unit_price: "", discount_percent: "" }])
                }
              >
                Add product
              </Button>
              <span style={{ flex: 1 }} />
              <Button onClick={() => setEditing(false)}>Cancel</Button>
              <Button variant="primary" loading={busy} onClick={() => void save()}>
                Save products
              </Button>
            </Actions>
          </>
        ) : items.data?.items.length ? (
          <ul className={s.timeline}>
            {items.data.items.map((i) => (
              <li key={i.id}>
                <span>
                  {i.name}
                  <span className="muted" style={{ display: "block", fontSize: 12 }}>
                    {formatQty(i.quantity)} × {formatMoney(i.unit_price, items.data!.currency)}
                    {i.discount_percent !== "0.0000" ? ` less ${trim(i.discount_percent)}%` : ""}
                  </span>
                </span>
                <span>{formatMoney(i.amount, items.data!.currency)}</span>
              </li>
            ))}
            <li>
              <strong>Deal value (before tax)</strong>
              <strong>{formatMoney(items.data.value, items.data.currency)}</strong>
            </li>
          </ul>
        ) : (
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>
            Add the products being discussed; the deal value follows them.
          </p>
        )}
      </Panel>
      <Panel
        title="Quotations"
        actions={
          can("quotation:write") ? (
            <ButtonLink variant="ghost" href={`/quotations/new?deal_id=${dealId}`}>
              Create quotation
            </ButtonLink>
          ) : null
        }
      >
        {quotes.data?.length ? (
          <ul className={s.timeline}>
            {quotes.data.map((q) => (
              <li key={q.id}>
                <span>
                  <Link href={`/quotations/${q.id}`}>{q.number}</Link>{" "}
                  <Badge tone={QUOTATION_STATUS[q.effective_status].tone}>
                    {QUOTATION_STATUS[q.effective_status].label}
                  </Badge>
                  <span className="muted" style={{ display: "block", fontSize: 12 }}>
                    v{q.version} · valid until {formatDate(q.valid_until)}
                  </span>
                </span>
                <span>{formatMoney(q.grand_total, q.currency)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>
            No quotations yet.
          </p>
        )}
      </Panel>
    </>
  );
}
