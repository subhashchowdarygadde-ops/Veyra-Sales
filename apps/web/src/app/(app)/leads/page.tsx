"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { LEAD_STATUS, type Lead, type LeadStatus } from "@/lib/crm";
import { formatDate, fullName } from "@/lib/format";
import { useSession } from "@/lib/session";
import { qs, useDebounced, usePaged } from "@/lib/use-paged";
import {
  Alert,
  Badge,
  Button,
  ButtonLink,
  EmptyState,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
} from "@/components/ui";
import {
  ExportButton,
  LoadMore,
  MemberSelect,
  TagList,
  crmStyles as s,
  useMembers,
} from "@/components/crm/common";
import { LeadDialog } from "@/components/crm/forms";

export default function LeadsPage() {
  const { can } = useSession();
  const router = useRouter();
  const { members, nameOf } = useMembers();
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<LeadStatus | "">("");
  const [owner, setOwner] = useState("");
  const [dueOnly, setDueOnly] = useState(false);
  const [creating, setCreating] = useState(false);
  const search = useDebounced(q);
  const list = usePaged<Lead>(
    `/leads${qs({ q: search, status, owner_member_id: owner, follow_up_due: dueOnly || undefined })}`,
  );
  const filtered = Boolean(q || status || owner || dueOnly);

  return (
    <>
      <PageHeader
        title="Leads"
        description="People and businesses who may buy from you. Qualify them, then convert them into customers."
        actions={
          <>
            {can("crm:export") ? <ExportButton entity="leads" /> : null}
            {can("crm:import") ? <ButtonLink href="/leads/import">Import</ButtonLink> : null}
            {can("lead:write") ? (
              <Button variant="primary" onClick={() => setCreating(true)}>
                New lead
              </Button>
            ) : null}
          </>
        }
      />
      <div className={s.toolbar}>
        <Input
          className={s.search}
          type="search"
          placeholder="Search name, email, phone, company"
          aria-label="Search leads"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <Select
          aria-label="Status"
          value={status}
          onChange={(e) => setStatus(e.target.value as LeadStatus | "")}
        >
          <option value="">All statuses</option>
          {Object.entries(LEAD_STATUS).map(([k, v]) => (
            <option key={k} value={k}>
              {v.label}
            </option>
          ))}
        </Select>
        <MemberSelect
          id="lead_owner_filter"
          value={owner}
          onChange={setOwner}
          members={members}
          allowAll="Any owner"
        />
        <label style={{ display: "inline-flex", gap: 6, alignItems: "center", fontSize: 13 }}>
          <input type="checkbox" checked={dueOnly} onChange={(e) => setDueOnly(e.target.checked)} /> Follow-up
          due
        </label>
      </div>
      {list.error ? <Alert>{list.error.message}</Alert> : null}
      {list.loading && !list.items.length ? (
        <Loading />
      ) : !list.items.length ? (
        filtered ? (
          <EmptyState title="No matching leads" body="Try a different search or clear the filters." />
        ) : (
          <EmptyState
            title="No leads yet"
            body="Add your first lead, or import a list from a spreadsheet."
            action={
              can("lead:write") ? (
                <Button variant="primary" onClick={() => setCreating(true)}>
                  New lead
                </Button>
              ) : undefined
            }
          />
        )
      ) : (
        <Table
          label="Leads"
          head={
            <tr>
              <th>Lead</th>
              <th>Company</th>
              <th>Contact</th>
              <th>Status</th>
              <th>Source</th>
              <th>Owner</th>
              <th>Follow-up</th>
            </tr>
          }
        >
          {list.items.map((l) => (
            <tr key={l.id}>
              <td>
                <Link href={`/leads/${l.id}`} className={s.cellMain}>
                  {fullName(l)}
                </Link>
                <span className={s.cellSub}>
                  {l.number} <TagList tags={l.tags} />
                </span>
              </td>
              <td>{l.company_name ?? <span className="muted">—</span>}</td>
              <td>
                {l.email ?? ""}
                <span className={s.cellSub}>{l.phone}</span>
              </td>
              <td>
                <Badge tone={LEAD_STATUS[l.status].tone}>{LEAD_STATUS[l.status].label}</Badge>
              </td>
              <td className="muted">{l.source ?? "—"}</td>
              <td>{nameOf(l.owner_member_id)}</td>
              <td
                className={
                  l.next_follow_up_at && new Date(l.next_follow_up_at) < new Date() ? s.overdue : "muted"
                }
              >
                {formatDate(l.next_follow_up_at)}
              </td>
            </tr>
          ))}
        </Table>
      )}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={() => void list.loadMore()} />
      <LeadDialog
        open={creating}
        onClose={() => setCreating(false)}
        onSaved={(lead) => router.push(`/leads/${lead.id}`)}
      />
    </>
  );
}
