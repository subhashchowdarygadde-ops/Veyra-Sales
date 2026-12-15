"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { apiPost } from "@/lib/api";
import { DEAL_STATUS, type Deal, type Pipeline, type Stage } from "@/lib/crm";
import { formatDate, formatDateTime, formatMoney } from "@/lib/format";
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
  KeyValue,
  Loading,
  PageHeader,
  Panel,
  Textarea,
} from "@/components/ui";
import { ActivityPanel } from "@/components/crm/activity-panel";
import { TagList, crmStyles as s, useMembers } from "@/components/crm/common";
import { DealDialog } from "@/components/crm/forms";

interface HistoryRow {
  id: string;
  from_stage_name: string | null;
  to_stage_name: string;
  changed_by_name: string | null;
  changed_at: string;
}

export default function DealPage() {
  const { id } = useParams<{ id: string }>();
  const { can } = useSession();
  const { nameOf } = useMembers();
  const deal = useResource<Deal>(`/deals/${id}`);
  const history = useResource<HistoryRow[]>(`/deals/${id}/history`);
  const pipelines = useResource<Pipeline[]>("/pipelines");
  const [editing, setEditing] = useState(false);
  const [losing, setLosing] = useState<Stage | null>(null);
  const [reason, setReason] = useState("");
  const { run, error, fieldErrors, busy } = useSubmit();

  if (deal.loading && !deal.data) return <Loading />;
  if (deal.error || !deal.data) return <Alert>{deal.error?.message ?? "Deal not found"}</Alert>;
  const d = deal.data;
  const stages = pipelines.data?.find((p) => p.id === d.pipeline_id)?.stages ?? [];
  const canWrite = can("deal:write");

  async function move(stage: Stage, lostReason?: string) {
    if (stage.kind === "lost" && !lostReason) {
      setReason("");
      setLosing(stage);
      return;
    }
    const ok = await run(() =>
      apiPost(`/deals/${d.id}/move`, {
        stage_id: stage.id,
        ...(lostReason ? { lost_reason: lostReason } : {}),
      }),
    );
    if (ok) {
      setLosing(null);
      await Promise.all([deal.reload(), history.reload()]);
    }
  }
  const won = stages.find((st) => st.kind === "won");
  const lost = stages.find((st) => st.kind === "lost");

  return (
    <>
      <div className={s.crumbs}>
        <Link href="/deals">Deals</Link> / {d.number}
      </div>
      <PageHeader
        title={d.name}
        description={`${d.company_name} · ${formatMoney(d.value, d.currency)}`}
        actions={
          canWrite ? (
            <>
              <Button onClick={() => setEditing(true)}>Edit</Button>
              {d.status === "open" && lost ? (
                <Button variant="danger" onClick={() => void move(lost)}>
                  Mark lost
                </Button>
              ) : null}
              {d.status === "open" && won ? (
                <Button variant="primary" onClick={() => void move(won)} loading={busy}>
                  Mark won
                </Button>
              ) : null}
            </>
          ) : null
        }
      />
      {error || fieldErrors.value ? <Alert>{fieldErrors.value ?? error}</Alert> : null}
      {d.status === "won" ? <Alert tone="success">Won on {formatDate(d.won_at)}.</Alert> : null}
      {d.status === "lost" ? (
        <Alert tone="info">
          Lost on {formatDate(d.lost_at)}: {d.lost_reason}
        </Alert>
      ) : null}

      <Panel title="Stage">
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }} role="group" aria-label="Move to stage">
          {stages.map((st) => (
            <Button
              key={st.id}
              variant={st.id === d.stage_id ? "primary" : "secondary"}
              aria-pressed={st.id === d.stage_id}
              disabled={!canWrite || busy}
              onClick={() => st.id !== d.stage_id && void move(st)}
            >
              {st.name}
            </Button>
          ))}
        </div>
        <p className="muted" style={{ fontSize: 13, marginBottom: 0 }}>
          In {d.stage_name} since {formatDateTime(d.stage_entered_at)} · {d.probability}% probability
        </p>
      </Panel>

      <div className={s.detail}>
        <div>
          <ActivityPanel context={{ deal_id: d.id }} />
          <Panel title="Stage history">
            <ul className={s.list}>
              {history.data?.map((h) => (
                <li key={h.id}>
                  <span>
                    {h.from_stage_name ? `${h.from_stage_name} → ` : "Created in "}
                    {h.to_stage_name}
                    <span className={s.cellSub}>{h.changed_by_name ?? ""}</span>
                  </span>
                  <span className="muted">{formatDateTime(h.changed_at)}</span>
                </li>
              ))}
            </ul>
          </Panel>
        </div>
        <div>
          <Panel title="Details">
            <KeyValue
              items={[
                [
                  "Status",
                  <Badge key="st" tone={DEAL_STATUS[d.status].tone}>
                    {DEAL_STATUS[d.status].label}
                  </Badge>,
                ],
                ["Deal number", d.number],
                ["Value", formatMoney(d.value, d.currency)],
                [
                  "Company",
                  <Link key="co" href={`/companies/${d.company_id}`}>
                    {d.company_name}
                  </Link>,
                ],
                ["Primary contact", d.primary_contact_name],
                ["Expected close", d.expected_close_date ? formatDate(d.expected_close_date) : null],
                ["Owner", nameOf(d.owner_member_id)],
                ["Source", d.source],
                [
                  "From lead",
                  d.lead_id ? (
                    <Link key="ld" href={`/leads/${d.lead_id}`}>
                      Open lead
                    </Link>
                  ) : null,
                ],
                ["Tags", d.tags.length ? <TagList tags={d.tags} /> : null],
              ]}
            />
            {d.description ? (
              <p style={{ fontSize: 13, whiteSpace: "pre-wrap", marginBottom: 0 }}>{d.description}</p>
            ) : null}
          </Panel>
          <Panel title="Quotations">
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>
              Quotations for this deal will appear here once the quotations module is enabled.
            </p>
          </Panel>
        </div>
      </div>

      <DealDialog
        open={editing}
        deal={d}
        onClose={() => setEditing(false)}
        onSaved={() => {
          setEditing(false);
          void deal.reload();
        }}
      />
      <Dialog open={losing !== null} title="Mark deal as lost" onClose={() => setLosing(null)}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (losing) void move(losing, reason);
          }}
        >
          <Field label="Why was it lost?" htmlFor="deal_detail_lost_reason">
            <Textarea
              id="deal_detail_lost_reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
          <Actions>
            <Button type="button" onClick={() => setLosing(null)}>
              Cancel
            </Button>
            <Button type="submit" variant="danger" disabled={!reason.trim()} loading={busy}>
              Mark lost
            </Button>
          </Actions>
        </form>
      </Dialog>
    </>
  );
}
