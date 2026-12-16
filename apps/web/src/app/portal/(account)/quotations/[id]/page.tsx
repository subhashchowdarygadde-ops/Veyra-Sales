"use client";

import { useParams } from "next/navigation";
import { useState } from "react";
import { ApiError, apiPost } from "@/lib/api";
import { formatDate, formatDateTime, formatMoney } from "@/lib/format";
import type { PortalQuotation } from "@/lib/portal";
import { QUOTATION_STATUS } from "@/lib/sales";
import { Actions, Alert, Badge, Button, ButtonLink, Field, Loading, Textarea } from "@/components/ui";
import { DocumentView, salesStyles as ds } from "@/components/sales/document-view";
import { portalSessionEnded, usePortalData, usePortalMe } from "../../portal-context";

/** One quotation; the signed-in customer can accept or decline it in their own name. */
export default function PortalQuotationPage() {
  const { id } = useParams<{ id: string }>();
  const { me } = usePortalMe();
  const { data: q, setData, error } = usePortalData<PortalQuotation>(`/portal/quotations/${id}`);
  const [mode, setMode] = useState<null | "accept" | "reject">(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  async function respond() {
    setBusy(true);
    setActionError(null);
    try {
      setData(
        await apiPost<PortalQuotation>(
          `/portal/quotations/${id}/${mode}`,
          mode === "accept" ? { note: text || null } : { reason: text },
        ),
      );
      setMode(null);
    } catch (e) {
      if (!portalSessionEnded(e))
        setActionError(e instanceof ApiError ? e.message : "Could not record your answer. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (error) return <Alert>{error}</Alert>;
  if (!q) return <Loading />;
  const st = QUOTATION_STATUS[q.status];
  const name = [me.first_name, me.last_name].filter(Boolean).join(" ");
  return (
    <>
      <div className={ds.publicHeader}>
        <div>
          <p className="muted" style={{ margin: 0 }}>
            Quotation from {q.organization}
          </p>
          <h1>{q.number}</h1>
          <p className="muted" style={{ margin: "4px 0 0" }}>
            Version {q.version} · dated {formatDate(q.issue_date)} · valid until {formatDate(q.valid_until)}
          </p>
        </div>
        <Actions>
          <Badge tone={st.tone}>{st.label}</Badge>
          <ButtonLink href={`/api/v1/portal/quotations/${id}/pdf?download=1`}>Download PDF</ButtonLink>
        </Actions>
      </div>
      {q.status === "accepted" ? (
        <Alert tone="success">
          Accepted by {q.decided_by_name} on {formatDateTime(q.decided_at)}. {q.organization} can see your
          acceptance.
        </Alert>
      ) : null}
      {q.status === "rejected" ? (
        <Alert tone="info">
          Declined by {q.decided_by_name}: {q.rejection_reason}
        </Alert>
      ) : null}
      {q.status === "expired" ? (
        <Alert tone="info">
          This quotation expired on {formatDate(q.valid_until)}. Ask {q.organization} for a revised quotation.
        </Alert>
      ) : null}
      <DocumentView doc={q} />
      {q.can_respond ? (
        <div className={ds.respond}>
          {mode === null ? (
            <Actions>
              <span style={{ flex: 1 }}>
                Total {formatMoney(q.grand_total, q.currency)}. Would you like to go ahead?
              </span>
              <Button onClick={() => setMode("reject")}>Decline</Button>
              <Button variant="primary" onClick={() => setMode("accept")}>
                Accept quotation
              </Button>
            </Actions>
          ) : (
            <>
              {actionError ? <Alert>{actionError}</Alert> : null}
              <Field label={mode === "accept" ? "Note (optional)" : "Reason"} htmlFor="portal-text">
                <Textarea id="portal-text" value={text} onChange={(e) => setText(e.target.value)} />
              </Field>
              <p className="muted" style={{ fontSize: 13 }}>
                {mode === "accept"
                  ? `You are accepting ${q.number} version ${q.version} for ${formatMoney(q.grand_total, q.currency)} as ${name}. The time and your IP address are recorded.`
                  : "Your reason helps the sender prepare a better offer."}
              </p>
              <Actions>
                <Button onClick={() => setMode(null)}>Back</Button>
                <Button
                  variant={mode === "accept" ? "primary" : "danger"}
                  loading={busy}
                  disabled={mode === "reject" && !text.trim()}
                  onClick={() => void respond()}
                >
                  {mode === "accept" ? "Confirm acceptance" : "Decline quotation"}
                </Button>
              </Actions>
            </>
          )}
        </div>
      ) : null}
    </>
  );
}
