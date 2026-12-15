"use client";

import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { ApiError, apiGet, apiPost } from "@/lib/api";
import { formatDate, formatDateTime, formatMoney, setFormatLocale } from "@/lib/format";
import { QUOTATION_STATUS, type DocTotals, type QuotationStatus } from "@/lib/sales";
import { Actions, Alert, Badge, Button, ButtonLink, Field, Input, Loading, Textarea } from "@/components/ui";
import { DocumentView, salesStyles as s } from "@/components/sales/document-view";

interface PublicQuotation extends DocTotals {
  organization: string;
  number: string;
  status: QuotationStatus;
  version: number;
  issue_date: string;
  valid_until: string;
  decided_at: string | null;
  decided_by_name: string | null;
  rejection_reason: string | null;
  can_respond: boolean;
}

/** The customer's view of a sent quotation, reached through the emailed link. No sign-in. */
export default function PublicQuotationPage() {
  const { token } = useParams<{ token: string }>();
  const [q, setQ] = useState<PublicQuotation | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [mode, setMode] = useState<null | "accept" | "reject">(null);
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const d = await apiGet<PublicQuotation>(`/public/quotations/${token}`);
      setFormatLocale(d.supplier.locale ?? "en");
      setQ(d);
    } catch (e) {
      setLoadError(
        e instanceof ApiError && e.status === 404
          ? "This link is not valid or has expired. Ask the sender for a new link."
          : "Could not load the quotation. Try again shortly.",
      );
    }
  }, [token]);
  useEffect(() => {
    void load();
  }, [load]);

  async function respond() {
    setBusy(true);
    setError(null);
    try {
      setQ(
        await apiPost<PublicQuotation>(
          `/public/quotations/${token}/${mode}`,
          mode === "accept" ? { name, note: text || null } : { name, reason: text },
        ),
      );
      setMode(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not send your response. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (loadError)
    return (
      <main className={s.publicWrap}>
        <Alert>{loadError}</Alert>
      </main>
    );
  if (!q)
    return (
      <main className={s.publicWrap}>
        <Loading />
      </main>
    );
  const status = QUOTATION_STATUS[q.status];
  return (
    <main className={s.publicWrap}>
      <div className={s.publicHeader}>
        <div>
          <p className="muted" style={{ margin: 0 }}>
            Quotation from {q.organization}
          </p>
          <h1>{q.number}</h1>
          <p className="muted" style={{ margin: "4px 0 0" }}>
            Issued {formatDate(q.issue_date)} · valid until {formatDate(q.valid_until)} · version {q.version}
          </p>
        </div>
        <Actions>
          <Badge tone={status.tone}>{status.label}</Badge>
          <ButtonLink href={`/api/v1/public/quotations/${token}/pdf?download=1`}>Download PDF</ButtonLink>
        </Actions>
      </div>
      {q.status === "accepted" ? (
        <Alert tone="success">
          Accepted by {q.decided_by_name} on {formatDateTime(q.decided_at)}. Thank you. Your acceptance has
          been recorded and {q.organization} can see it.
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
        <div className={s.respond}>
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
              {error ? <Alert>{error}</Alert> : null}
              <Field label="Your name" htmlFor="pub-name">
                <Input
                  id="pub-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  autoComplete="name"
                />
              </Field>
              <Field label={mode === "accept" ? "Note (optional)" : "Reason"} htmlFor="pub-text">
                <Textarea id="pub-text" value={text} onChange={(e) => setText(e.target.value)} />
              </Field>
              <p className="muted" style={{ fontSize: 13 }}>
                {mode === "accept"
                  ? `By accepting you confirm ${q.number} version ${q.version} for ${formatMoney(q.grand_total, q.currency)}. Your name, the time and your IP address are recorded.`
                  : "Your reason helps the sender prepare a better offer."}
              </p>
              <Actions>
                <Button onClick={() => setMode(null)}>Back</Button>
                <Button
                  variant={mode === "accept" ? "primary" : "danger"}
                  loading={busy}
                  disabled={!name.trim() || (mode === "reject" && !text.trim())}
                  onClick={() => void respond()}
                >
                  {mode === "accept" ? "Confirm acceptance" : "Decline quotation"}
                </Button>
              </Actions>
            </>
          )}
        </div>
      ) : null}
      <p className={s.poweredBy}>Sent with VEYRA Sales</p>
    </main>
  );
}
