"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { apiPatch, apiPost } from "@/lib/api";
import { formatDate, formatDateTime, formatMoney, humanize } from "@/lib/format";
import type { Invoice } from "@/lib/billing";
import { ORDER_STATUS, type OrderStatus, type SalesOrder } from "@/lib/sales";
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
  KeyValue,
  Loading,
  PageHeader,
  Panel,
  Textarea,
} from "@/components/ui";
import { crmStyles as s } from "@/components/crm/common";
import { DocumentView, salesStyles as ss } from "@/components/sales/document-view";

const NEXT: Record<OrderStatus, { status: OrderStatus; label: string }[]> = {
  confirmed: [
    { status: "in_progress", label: "Start work" },
    { status: "fulfilled", label: "Mark fulfilled" },
  ],
  in_progress: [{ status: "fulfilled", label: "Mark fulfilled" }],
  fulfilled: [],
  cancelled: [],
};

export default function SalesOrderPage() {
  const { id } = useParams<{ id: string }>();
  const { can } = useSession();
  const router = useRouter();
  const order = useResource<SalesOrder>(`/sales-orders/${id}`);
  const invoices = useResource<Invoice[]>(can("invoice:read") ? `/invoices?sales_order_id=${id}` : null);
  const { run, busy, error, fieldErrors } = useSubmit();
  const [modal, setModal] = useState<null | "edit" | "cancel">(null);
  const [f, setF] = useState({ delivery: "", po: "", notes: "", reason: "" });

  if (order.loading && !order.data) return <Loading />;
  if (order.error || !order.data) return <Alert>{order.error?.message ?? "Sales order not found"}</Alert>;
  const o = order.data;
  const canWrite = can("sales_order:write");
  const open = !["fulfilled", "cancelled"].includes(o.status);

  async function act(fn: () => Promise<unknown>) {
    if ((await run(fn)) !== undefined) {
      setModal(null);
      await order.reload();
    }
  }

  return (
    <>
      <div className={s.crumbs}>
        <Link href="/sales-orders">Sales orders</Link> / {o.number}
      </div>
      <PageHeader
        title={o.number}
        description={`${o.company_name} · ${formatMoney(o.grand_total, o.currency)}`}
        actions={
          <>
            <Badge tone={ORDER_STATUS[o.status].tone}>{ORDER_STATUS[o.status].label}</Badge>
            {o.status !== "cancelled" &&
            can("invoice:write") &&
            invoices.data &&
            !invoices.data.some((i) => i.status !== "void") ? (
              <Button
                variant="primary"
                loading={busy}
                onClick={() =>
                  void run(() => apiPost<{ id: string }>(`/sales-orders/${o.id}/invoice`, {})).then(
                    (inv) => inv && router.push(`/invoices/${inv.id}`),
                  )
                }
              >
                Create invoice
              </Button>
            ) : null}
            {canWrite && open ? (
              <>
                <Button
                  onClick={() => {
                    setF({
                      delivery: o.expected_delivery_date ?? "",
                      po: o.customer_po_number ?? "",
                      notes: o.notes ?? "",
                      reason: "",
                    });
                    setModal("edit");
                  }}
                >
                  Edit
                </Button>
                {NEXT[o.status].map((n) => (
                  <Button
                    key={n.status}
                    variant="primary"
                    loading={busy}
                    onClick={() =>
                      void act(() => apiPost(`/sales-orders/${o.id}/status`, { status: n.status }))
                    }
                  >
                    {n.label}
                  </Button>
                ))}
              </>
            ) : null}
          </>
        }
      />
      {error && !modal ? <Alert>{error}</Alert> : null}
      {o.status === "cancelled" ? <Alert tone="info">Cancelled: {o.cancel_reason}</Alert> : null}
      <div className={s.detail}>
        <div>
          <DocumentView doc={o} />
        </div>
        <div>
          <Panel title="Order">
            <KeyValue
              items={[
                [
                  "Customer",
                  <Link key="c" href={`/companies/${o.company_id}`}>
                    {o.company_name}
                  </Link>,
                ],
                [
                  "Quotation",
                  o.quotation_id ? (
                    <Link
                      key="q"
                      href={`/quotations/${o.quotation_id}?version=${o.quotation_version}`}
                    >{`${o.quotation_number} v${o.quotation_version}`}</Link>
                  ) : null,
                ],
                ["Order date", formatDate(o.order_date)],
                ["Expected delivery", formatDate(o.expected_delivery_date)],
                ["Customer PO", o.customer_po_number],
                ["Owner", o.owner_name],
                [
                  "Invoice",
                  invoices.data?.length
                    ? invoices.data.map((i) => (
                        <Link key={i.id} href={`/invoices/${i.id}`} style={{ marginRight: 8 }}>
                          {i.number ?? "Draft invoice"}
                          {i.status === "void" ? " (void)" : ""}
                        </Link>
                      ))
                    : "Not invoiced yet",
                ],
              ]}
            />
          </Panel>
          <Panel title="History">
            <ul className={ss.timeline} aria-label="Order history">
              {o.history?.map((h) => (
                <li key={h.id}>
                  <span>
                    {humanize(h.event)}
                    <span className={s.cellSub}>
                      {h.actor_name ?? ""}
                      {h.note ? ` · ${h.note}` : ""}
                    </span>
                  </span>
                  <span className="muted">{formatDateTime(h.occurred_at)}</span>
                </li>
              ))}
            </ul>
          </Panel>
          {canWrite && open ? (
            <Button variant="ghost" onClick={() => (setF((x) => ({ ...x, reason: "" })), setModal("cancel"))}>
              Cancel order
            </Button>
          ) : null}
        </div>
      </div>

      <Dialog open={modal === "edit"} title={`Edit ${o.number}`} onClose={() => setModal(null)}>
        {error ? <Alert>{error}</Alert> : null}
        <Field
          label="Expected delivery or service date"
          htmlFor="so-delivery"
          error={fieldErrors.expected_delivery_date}
        >
          <Input
            id="so-delivery"
            type="date"
            value={f.delivery}
            onChange={(e) => setF({ ...f, delivery: e.target.value })}
          />
        </Field>
        <Field label="Customer PO number" htmlFor="so-po">
          <Input id="so-po" value={f.po} onChange={(e) => setF({ ...f, po: e.target.value })} />
        </Field>
        <Field label="Notes" htmlFor="so-notes">
          <Textarea id="so-notes" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} />
        </Field>
        <Actions>
          <Button onClick={() => setModal(null)}>Close</Button>
          <Button
            variant="primary"
            loading={busy}
            onClick={() =>
              void act(() =>
                apiPatch(`/sales-orders/${o.id}`, {
                  expected_delivery_date: f.delivery || null,
                  customer_po_number: f.po || null,
                  notes: f.notes || null,
                }),
              )
            }
          >
            Save
          </Button>
        </Actions>
      </Dialog>
      <Dialog open={modal === "cancel"} title="Cancel order" onClose={() => setModal(null)}>
        {error ? <Alert>{error}</Alert> : null}
        <Field label="Reason" htmlFor="so-reason" error={fieldErrors.reason}>
          <Textarea
            id="so-reason"
            value={f.reason}
            onChange={(e) => setF({ ...f, reason: e.target.value })}
          />
        </Field>
        <Actions>
          <Button onClick={() => setModal(null)}>Close</Button>
          <Button
            variant="danger"
            loading={busy}
            disabled={!f.reason.trim()}
            onClick={() =>
              void act(() =>
                apiPost(`/sales-orders/${o.id}/status`, { status: "cancelled", reason: f.reason }),
              )
            }
          >
            Cancel order
          </Button>
        </Actions>
      </Dialog>
    </>
  );
}
