"use client";

import { Badge, Button, Input, Select } from "@/components/ui";
import { useResource } from "@/lib/use-resource";
import { STATUS, emptyItem, type RecurringItem, type SubscriptionStatus } from "@/lib/subscriptions";
import ss from "@/components/sales/sales.module.css";

export function SubscriptionStatusBadge({
  status,
  cancelAtEnd,
}: {
  status: SubscriptionStatus;
  cancelAtEnd?: boolean;
}) {
  const s = STATUS[status];
  return (
    <>
      <Badge tone={s.tone}>{s.label}</Badge>
      {cancelAtEnd ? <Badge tone="warning">Cancels at period end</Badge> : null}
    </>
  );
}

/** Lines billed every period: name, quantity, unit price (before tax) and tax category. */
export function RecurringItemsEditor({
  items,
  onChange,
  errors,
  idPrefix,
}: {
  items: RecurringItem[];
  onChange: (items: RecurringItem[]) => void;
  errors: Record<string, string>;
  idPrefix: string;
}) {
  const cats = useResource<{ id: string; name: string }[]>("/tax-categories");
  const set = (i: number, patch: Partial<RecurringItem>) =>
    onChange(items.map((it, j) => (j === i ? { ...it, ...patch } : it)));
  return (
    <div>
      <table className={ss.lines} aria-label="Recurring lines">
        <thead>
          <tr>
            <th>Item</th>
            <th style={{ width: 90 }}>Quantity</th>
            <th style={{ width: 140 }}>Unit price</th>
            <th style={{ width: 170 }}>Tax</th>
            <th style={{ width: 70 }} />
          </tr>
        </thead>
        <tbody>
          {items.map((it, i) => (
            <tr key={i}>
              <td>
                <Input
                  aria-label={`Line ${i + 1} item`}
                  id={`${idPrefix}-name-${i}`}
                  value={it.name}
                  invalid={!!errors[`items.${i}.name`]}
                  onChange={(e) => set(i, { name: e.target.value })}
                  placeholder="e.g. Managed support"
                />
              </td>
              <td>
                <Input
                  aria-label={`Line ${i + 1} quantity`}
                  inputMode="decimal"
                  value={it.quantity}
                  invalid={!!errors[`items.${i}.quantity`]}
                  onChange={(e) => set(i, { quantity: e.target.value.trim() })}
                />
              </td>
              <td>
                <Input
                  aria-label={`Line ${i + 1} unit price`}
                  inputMode="decimal"
                  value={it.unit_price}
                  invalid={!!errors[`items.${i}.unit_price`]}
                  onChange={(e) => set(i, { unit_price: e.target.value.trim() })}
                />
              </td>
              <td>
                <Select
                  aria-label={`Line ${i + 1} tax`}
                  value={it.tax_category_id}
                  invalid={!!errors[`items.${i}.tax_category_id`]}
                  onChange={(e) => set(i, { tax_category_id: e.target.value })}
                >
                  <option value="">Choose…</option>
                  {(cats.data ?? []).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
              </td>
              <td>
                {items.length > 1 ? (
                  <Button
                    variant="ghost"
                    type="button"
                    onClick={() => onChange(items.filter((_, j) => j !== i))}
                  >
                    Remove
                  </Button>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <Button
        variant="ghost"
        type="button"
        onClick={() => onChange([...items, emptyItem(items[0]?.tax_category_id)])}
      >
        Add line
      </Button>
      {errors.items ? (
        <p role="alert" style={{ color: "var(--danger)", fontSize: 13 }}>
          {errors.items}
        </p>
      ) : null}
    </div>
  );
}
