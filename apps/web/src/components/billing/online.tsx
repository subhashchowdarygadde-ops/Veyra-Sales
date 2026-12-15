"use client";

import { useEffect, useState } from "react";
import { apiPost, apiPostOnce, newIdempotencyKey } from "@/lib/api";
import { formatDateTime, formatMoney } from "@/lib/format";
import { ATTEMPT_STATUS, type GatewayList, type OnlineAttempt } from "@/lib/online";
import { useResource } from "@/lib/use-resource";
import { useSubmit } from "@/lib/use-submit";
import { Actions, Alert, Badge, Button, Dialog, Field, Input, Panel, Textarea } from "@/components/ui";
import { salesStyles as ss } from "@/components/sales/document-view";

/**
 * Refund an online payment through the gateway that collected it. Money moves at the gateway; the
 * refund is recorded with the gateway's refund id. One Idempotency-Key per opening of the dialog, so
 * a double click or a retry after a network error refunds once.
 */
export function GatewayRefundDialog({
  open,
  onClose,
  onDone,
  paymentId,
  available,
  currency,
  providerLabel,
}: {
  open: boolean;
  onClose: () => void;
  onDone: (status: string) => void;
  paymentId: string;
  available: string;
  currency: string;
  providerLabel: string;
}) {
  const [f, setF] = useState({ amount: "", reason: "" });
  const [key, setKey] = useState(newIdempotencyKey);
  const { run, busy, error, fieldErrors } = useSubmit();
  useEffect(() => {
    if (!open) return;
    setKey(newIdempotencyKey());
    setF({ amount: available, reason: "" });
  }, [open, available]);
  return (
    <Dialog open={open} title={`Refund through ${providerLabel}`} onClose={onClose}>
      {error ? <Alert>{error}</Alert> : null}
      <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
        {providerLabel} sends the money back to the customer&apos;s card or account. Up to{" "}
        {formatMoney(available, currency)} (the part of this payment not applied to invoices) can be refunded.
      </p>
      <Field label={`Amount (${currency})`} htmlFor="gr-amount" error={fieldErrors.amount}>
        <Input
          id="gr-amount"
          inputMode="decimal"
          value={f.amount}
          onChange={(e) => setF({ ...f, amount: e.target.value })}
        />
      </Field>
      <Field label="Reason" htmlFor="gr-reason" error={fieldErrors.reason}>
        <Textarea id="gr-reason" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} />
      </Field>
      <Actions>
        <Button onClick={onClose}>Close</Button>
        <Button
          variant="primary"
          disabled={busy || f.reason.trim().length < 3}
          onClick={() =>
            void run(() =>
              apiPostOnce<{ status: string }>(`/payments/${paymentId}/gateway-refund`, f, key),
            ).then((r) => r && onDone(r.status))
          }
        >
          {busy ? `Refunding through ${providerLabel}…` : "Refund"}
        </Button>
      </Actions>
    </Dialog>
  );
}

/** Invoice page panel: online checkouts for this invoice and a payment link staff can send. */
export function InvoiceOnlinePayments({
  invoiceId,
  payable,
  canRecord,
}: {
  invoiceId: string;
  payable: boolean;
  canRecord: boolean;
}) {
  const list = useResource<{ data: OnlineAttempt[] }>(`/online-payments?invoice_id=${invoiceId}&limit=20`);
  const gateways = useResource<GatewayList>("/payment-gateways");
  const { run, busy, error } = useSubmit();
  const [link, setLink] = useState<string | null>(null);
  const ready = gateways.data?.gateways.some((g) => g.ready) ?? false;
  if (!list.data?.data.length && !(payable && ready && canRecord)) return null;
  return (
    <Panel title="Online payments">
      {error ? <Alert>{error}</Alert> : null}
      {list.data?.data.length ? (
        <ul className={ss.timeline} aria-label="Online payments for this invoice">
          {list.data.data.map((a) => (
            <li key={a.id}>
              <span>
                <Badge tone={ATTEMPT_STATUS[a.status].tone}>{ATTEMPT_STATUS[a.status].label}</Badge>{" "}
                {formatMoney(a.amount_received ?? a.amount, a.currency)}
                {a.needs_review ? <Badge tone="danger">Needs review</Badge> : null}
                <span className="muted" style={{ display: "block", fontSize: 12 }}>
                  {formatDateTime(a.created_at)}
                  {a.payment_number ? ` · receipt ${a.payment_number}` : ""}
                  {a.failure_message ? ` · ${a.failure_message}` : ""}
                </span>
              </span>
              {["open", "processing"].includes(a.status) && canRecord ? (
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() =>
                    void run(() => apiPost(`/online-payments/${a.id}/refresh`)).then(() => list.reload())
                  }
                >
                  Check status
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {payable && ready && canRecord ? (
        <>
          {link ? (
            <Input
              readOnly
              aria-label="Payment link URL"
              value={link}
              onFocus={(e) => e.currentTarget.select()}
            />
          ) : (
            <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
              A payment link opens the gateway&apos;s checkout for the balance due. It works for one hour.
            </p>
          )}
          <Actions>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() =>
                void run(() =>
                  apiPost<{ checkout_url: string }>(`/invoices/${invoiceId}/checkout-link`),
                ).then((r) => {
                  if (!r) return;
                  setLink(r.checkout_url);
                  void list.reload();
                })
              }
            >
              Create payment link
            </Button>
          </Actions>
        </>
      ) : null}
    </Panel>
  );
}
