"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { apiPatch, apiPost } from "@/lib/api";
import { LEAD_STATUS, countryName, regionLabel, type Lead, type LeadStatus } from "@/lib/crm";
import { formatDate, formatDateTime, fullName } from "@/lib/format";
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
  Select,
  Textarea,
} from "@/components/ui";
import { ActivityPanel } from "@/components/crm/activity-panel";
import { TagList, crmStyles as s, useMembers } from "@/components/crm/common";
import { ConvertDialog, LeadDialog } from "@/components/crm/forms";

const NEXT_STATUSES: LeadStatus[] = ["new", "contacted", "qualified", "unqualified", "lost"];

export default function LeadPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { can, org } = useSession();
  const { nameOf } = useMembers();
  const lead = useResource<Lead>(`/leads/${id}`);
  const [editing, setEditing] = useState(false);
  const [converting, setConverting] = useState(false);
  const [losing, setLosing] = useState(false);
  const [lostReason, setLostReason] = useState("");
  const { run, error, busy } = useSubmit();

  if (lead.loading && !lead.data) return <Loading />;
  if (lead.error || !lead.data) return <Alert>{lead.error?.message ?? "Lead not found"}</Alert>;
  const l = lead.data;
  const converted = l.status === "converted";
  const canWrite = can("lead:write") && !converted && !l.archived_at;

  async function setStatus(status: LeadStatus, reason?: string) {
    const ok = await run(() =>
      apiPatch<Lead>(`/leads/${l.id}`, { status, ...(reason ? { lost_reason: reason } : {}) }),
    );
    if (ok) {
      setLosing(false);
      await lead.reload();
    }
  }
  async function archive() {
    const ok = await run(() => apiPost(`/leads/${l.id}/${l.archived_at ? "restore" : "archive"}`));
    if (ok) await lead.reload();
  }

  return (
    <>
      <div className={s.crumbs}>
        <Link href="/leads">Leads</Link> / {l.number}
      </div>
      <PageHeader
        title={fullName(l)}
        description={[l.job_title, l.company_name].filter(Boolean).join(" at ") || undefined}
        actions={
          <>
            {canWrite ? <Button onClick={() => setEditing(true)}>Edit</Button> : null}
            {can("lead:delete") && !converted ? (
              <Button variant="ghost" onClick={() => void archive()}>
                {l.archived_at ? "Restore" : "Archive"}
              </Button>
            ) : null}
            {can("lead:convert") && !converted && !l.archived_at ? (
              <Button
                variant="primary"
                onClick={() => setConverting(true)}
                disabled={l.status !== "qualified"}
                title={l.status !== "qualified" ? "Mark the lead qualified to convert it" : undefined}
              >
                Convert
              </Button>
            ) : null}
          </>
        }
      />
      {error ? <Alert>{error}</Alert> : null}
      {l.archived_at ? <Alert tone="info">This lead is archived.</Alert> : null}
      {converted ? (
        <Alert tone="success">
          Converted on {formatDate(l.converted_at)}.{" "}
          {l.converted_company_id ? (
            <Link href={`/companies/${l.converted_company_id}`}>Open the customer</Link>
          ) : null}
          {l.converted_deal_id ? (
            <>
              {" · "}
              <Link href={`/deals/${l.converted_deal_id}`}>Open the deal</Link>
            </>
          ) : null}
        </Alert>
      ) : null}

      <div className={s.detail}>
        <div>
          <Panel
            title="Status"
            actions={
              canWrite ? (
                <Select
                  aria-label="Lead status"
                  value={l.status}
                  disabled={busy}
                  onChange={(e) => {
                    const next = e.target.value as LeadStatus;
                    if (next === "lost") setLosing(true);
                    else void setStatus(next);
                  }}
                >
                  {NEXT_STATUSES.map((st) => (
                    <option key={st} value={st}>
                      {LEAD_STATUS[st].label}
                    </option>
                  ))}
                </Select>
              ) : null
            }
          >
            <Badge tone={LEAD_STATUS[l.status].tone}>{LEAD_STATUS[l.status].label}</Badge>
            {l.status === "lost" && l.lost_reason ? <span className="muted"> · {l.lost_reason}</span> : null}
            {l.status !== "qualified" && !converted && can("lead:convert") ? (
              <p className="muted" style={{ fontSize: 13, margin: "8px 0 0" }}>
                Qualify this lead to convert it into a customer.
              </p>
            ) : null}
          </Panel>
          <ActivityPanel context={{ lead_id: l.id }} />
        </div>
        <div>
          <Panel title="Details">
            <KeyValue
              items={[
                ["Lead number", l.number],
                ["Email", l.email ? <a href={`mailto:${l.email}`}>{l.email}</a> : null],
                ["Phone", l.phone ? <a href={`tel:${l.phone}`}>{l.phone}</a> : null],
                ["Company", l.company_name],
                ["Website", l.website],
                ["Source", l.source],
                [
                  "Location",
                  [
                    l.city,
                    regionLabel(l.country, l.region_code),
                    l.country !== org?.country ? countryName(l.country) : null,
                  ]
                    .filter(Boolean)
                    .join(", "),
                ],
                ["Owner", nameOf(l.owner_member_id)],
                ["Next follow-up", l.next_follow_up_at ? formatDateTime(l.next_follow_up_at) : null],
                ["Last contacted", l.last_contacted_at ? formatDateTime(l.last_contacted_at) : null],
                ["Created", formatDate(l.created_at)],
                ["Tags", l.tags.length ? <TagList tags={l.tags} /> : null],
              ]}
            />
            {l.description ? (
              <p style={{ fontSize: 13, whiteSpace: "pre-wrap", marginBottom: 0 }}>{l.description}</p>
            ) : null}
          </Panel>
        </div>
      </div>

      <LeadDialog
        open={editing}
        lead={l}
        onClose={() => setEditing(false)}
        onSaved={() => {
          setEditing(false);
          void lead.reload();
        }}
      />
      <ConvertDialog
        open={converting}
        lead={l}
        onClose={() => setConverting(false)}
        onConverted={(r) => router.push(`/companies/${r.company.id}`)}
      />
      <Dialog open={losing} title="Mark lead as lost" onClose={() => setLosing(false)}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void setStatus("lost", lostReason);
          }}
        >
          <Field
            label="Reason"
            htmlFor="lost_reason"
            hint="e.g. no budget, chose a competitor, not reachable"
          >
            <Textarea id="lost_reason" value={lostReason} onChange={(e) => setLostReason(e.target.value)} />
          </Field>
          <Actions>
            <Button type="button" onClick={() => setLosing(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="danger" disabled={!lostReason.trim()} loading={busy}>
              Mark lost
            </Button>
          </Actions>
        </form>
      </Dialog>
    </>
  );
}
