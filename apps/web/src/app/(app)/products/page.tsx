"use client";

import { useState } from "react";
import { apiPatch, apiPost } from "@/lib/api";
import { dropEmpty } from "@/lib/crm";
import { formatMoney } from "@/lib/format";
import { UNITS, type Product, type TaxCategory } from "@/lib/sales";
import { useSession } from "@/lib/session";
import { qs, useDebounced, usePaged } from "@/lib/use-paged";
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
  Tabs,
  Textarea,
} from "@/components/ui";
import { LoadMore, crmStyles as s } from "@/components/crm/common";

type TypeFilter = "" | "goods" | "service";

export default function ProductsPage() {
  const { can, pack } = useSession();
  const [q, setQ] = useState("");
  const [type, setType] = useState<TypeFilter>("");
  const [editing, setEditing] = useState<Product | "new" | null>(null);
  const search = useDebounced(q);
  const list = usePaged<Product>(`/products${qs({ q: search, type })}`);
  return (
    <>
      <PageHeader
        title="Products and services"
        description={`What you sell, with its unit, price, ${pack.itemCodeLabel ? `${pack.itemCodeLabel} ` : ""}and tax category. Quotations copy these values when a line is added.`}
        actions={
          can("product:write") ? (
            <Button variant="primary" onClick={() => setEditing("new")}>
              New product or service
            </Button>
          ) : null
        }
      />
      <div className={s.toolbar}>
        <Tabs
          label="Type"
          value={type}
          onChange={setType}
          options={[
            { value: "", label: "All" },
            { value: "service", label: "Services" },
            { value: "goods", label: "Goods" },
          ]}
        />
        <Input
          className={s.search}
          type="search"
          placeholder={`Search name, SKU${pack.itemCodeLabel ? `, ${pack.itemCodeLabel}` : ""}`}
          aria-label="Search products"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      {list.error ? <Alert>{list.error.message}</Alert> : null}
      {list.loading && !list.items.length ? (
        <Loading />
      ) : !list.items.length ? (
        <EmptyState
          title={q ? "No matching products" : "No products yet"}
          body={q ? "Try a different search." : "Add the products and services you quote."}
        />
      ) : (
        <Table
          label="Products"
          head={
            <tr>
              <th>Name</th>
              <th>Type</th>
              <th>{pack.itemCodeLabel ?? "Item code"}</th>
              <th>Unit</th>
              <th style={{ textAlign: "right" }}>Selling price</th>
              <th>Tax</th>
              <th>Status</th>
              <th />
            </tr>
          }
        >
          {list.items.map((p) => (
            <tr key={p.id}>
              <td>
                <span className={s.cellMain}>{p.name}</span>
                <span className={s.cellSub}>
                  {p.sku ?? ""}
                  {p.category_name ? ` · ${p.category_name}` : ""}
                </span>
              </td>
              <td>{p.type === "service" ? "Service" : "Goods"}</td>
              <td>{p.item_code ?? <span className="muted">—</span>}</td>
              <td>{p.unit}</td>
              <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                {formatMoney(p.selling_price, p.currency)}
              </td>
              <td>{p.tax_category_name}</td>
              <td>{p.is_active ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>}</td>
              <td style={{ textAlign: "right" }}>
                {can("product:write") ? (
                  <Button variant="ghost" onClick={() => setEditing(p)} aria-label={`Edit ${p.name}`}>
                    Edit
                  </Button>
                ) : null}
              </td>
            </tr>
          ))}
        </Table>
      )}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={() => void list.loadMore()} />
      {editing ? (
        <ProductDialog
          product={editing === "new" ? undefined : editing}
          canSeeCost={can("product:read_cost")}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void list.reload();
          }}
        />
      ) : null}
    </>
  );
}

function ProductDialog({
  product,
  canSeeCost,
  onClose,
  onSaved,
}: {
  product?: Product;
  canSeeCost: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { org, pack } = useSession();
  const taxes = useResource<TaxCategory[]>("/tax-categories");
  const categories = useResource<{ id: string; name: string }[]>("/product-categories");
  const { run, busy, error, fieldErrors } = useSubmit();
  const strip = (v: string | null | undefined) =>
    v ? v.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "") : "";
  const [f, setF] = useState({
    type: product?.type ?? "service",
    name: product?.name ?? "",
    sku: product?.sku ?? "",
    description: product?.description ?? "",
    category_id: product?.category_id ?? "",
    unit: product?.unit ?? "NOS",
    item_code: product?.item_code ?? "",
    selling_price: strip(product?.selling_price),
    cost_price: strip(product?.cost_price),
    tax_category_id: product?.tax_category_id ?? "",
    discount_allowed: product?.discount_allowed ?? true,
    is_active: product?.is_active ?? true,
  });
  const [newCategory, setNewCategory] = useState("");
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));

  async function save() {
    const saved = await run(async () => {
      let categoryId = f.category_id;
      if (newCategory.trim())
        categoryId = (await apiPost<{ id: string }>("/product-categories", { name: newCategory.trim() })).id;
      const { cost_price, ...rest } = f;
      const body = {
        ...rest,
        category_id: categoryId || null,
        ...(canSeeCost ? { cost_price: cost_price || null } : {}),
      };
      return product
        ? apiPatch(`/products/${product.id}`, {
            ...body,
            sku: f.sku || null,
            item_code: f.item_code || null,
            description: f.description || null,
          })
        : apiPost("/products", dropEmpty(body));
    });
    if (saved) onSaved();
  }

  return (
    <Dialog open title={product ? `Edit ${product.name}` : "New product or service"} onClose={onClose} wide>
      {error ? <Alert>{error}</Alert> : null}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
          gap: "0 16px",
        }}
      >
        <Field label="Type" htmlFor="p-type">
          <Select id="p-type" value={f.type} onChange={(e) => set("type", e.target.value as typeof f.type)}>
            <option value="service">Service</option>
            <option value="goods">Goods</option>
          </Select>
        </Field>
        <Field label="Name" htmlFor="p-name" error={fieldErrors.name}>
          <Input
            id="p-name"
            value={f.name}
            onChange={(e) => set("name", e.target.value)}
            invalid={Boolean(fieldErrors.name)}
          />
        </Field>
        <Field label={f.type === "service" ? "Service code" : "SKU"} htmlFor="p-sku" error={fieldErrors.sku}>
          <Input id="p-sku" value={f.sku} onChange={(e) => set("sku", e.target.value)} />
        </Field>
        <Field
          label={
            pack.country === "IN"
              ? f.type === "service"
                ? "SAC"
                : "HSN"
              : `${pack.itemCodeLabel ?? "Item code"} (optional)`
          }
          htmlFor="p-hsn"
          hint={
            pack.country === "IN"
              ? f.type === "service"
                ? "6 digits starting with 99"
                : "4, 6 or 8 digits"
              : "Customs or product classification code, if you print one"
          }
          error={fieldErrors.item_code}
        >
          <Input
            id="p-hsn"
            value={f.item_code}
            onChange={(e) => set("item_code", e.target.value)}
            invalid={Boolean(fieldErrors.item_code)}
          />
        </Field>
        <Field label="Unit" htmlFor="p-unit">
          <Select id="p-unit" value={f.unit} onChange={(e) => set("unit", e.target.value)}>
            {[...new Set([f.unit, ...UNITS])].map((u) => (
              <option key={u}>{u}</option>
            ))}
          </Select>
        </Field>
        <Field
          label={`Selling price (${product?.currency ?? org?.default_currency ?? "INR"})`}
          htmlFor="p-price"
          error={fieldErrors.selling_price}
        >
          <Input
            id="p-price"
            inputMode="decimal"
            value={f.selling_price}
            onChange={(e) => set("selling_price", e.target.value)}
            invalid={Boolean(fieldErrors.selling_price)}
          />
        </Field>
        {canSeeCost ? (
          <Field
            label={`Cost price (${product?.currency ?? org?.default_currency ?? "INR"})`}
            htmlFor="p-cost"
            hint="Visible only to roles with cost access"
            error={fieldErrors.cost_price}
          >
            <Input
              id="p-cost"
              inputMode="decimal"
              value={f.cost_price}
              onChange={(e) => set("cost_price", e.target.value)}
            />
          </Field>
        ) : null}
        <Field label="Tax category" htmlFor="p-tax" error={fieldErrors.tax_category_id}>
          <Select
            id="p-tax"
            value={f.tax_category_id}
            onChange={(e) => set("tax_category_id", e.target.value)}
            invalid={Boolean(fieldErrors.tax_category_id)}
          >
            <option value="">Choose…</option>
            {(taxes.data ?? [])
              .filter((t) => !t.archived_at || t.id === f.tax_category_id)
              .map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
          </Select>
        </Field>
        <Field label="Category" htmlFor="p-cat">
          <Select id="p-cat" value={f.category_id} onChange={(e) => set("category_id", e.target.value)}>
            <option value="">None</option>
            {(categories.data ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Or a new category" htmlFor="p-newcat">
          <Input id="p-newcat" value={newCategory} onChange={(e) => setNewCategory(e.target.value)} />
        </Field>
        <Field label="Discounts" htmlFor="p-disc">
          <Select
            id="p-disc"
            value={f.discount_allowed ? "yes" : "no"}
            onChange={(e) => set("discount_allowed", e.target.value === "yes")}
          >
            <option value="yes">Discounts allowed</option>
            <option value="no">Fixed price, no discounts</option>
          </Select>
        </Field>
        <Field label="Status" htmlFor="p-active">
          <Select
            id="p-active"
            value={f.is_active ? "active" : "inactive"}
            onChange={(e) => set("is_active", e.target.value === "active")}
          >
            <option value="active">Active</option>
            <option value="inactive">Inactive (hidden from new quotations)</option>
          </Select>
        </Field>
      </div>
      <Field label="Description" htmlFor="p-desc" hint="Shown on quotations under the item name">
        <Textarea id="p-desc" value={f.description} onChange={(e) => set("description", e.target.value)} />
      </Field>
      <Actions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" loading={busy} onClick={() => void save()}>
          {product ? "Save" : "Create"}
        </Button>
      </Actions>
    </Dialog>
  );
}
