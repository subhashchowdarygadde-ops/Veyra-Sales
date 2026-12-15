"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { countryName, regionLabel, type Company } from "@/lib/crm";
import { useSession } from "@/lib/session";
import { qs, useDebounced, usePaged } from "@/lib/use-paged";
import { Alert, Badge, Button, EmptyState, Input, Loading, PageHeader, Select, Table } from "@/components/ui";
import { ExportButton, LoadMore, TagList, crmStyles as s, useMembers } from "@/components/crm/common";
import { CompanyDialog } from "@/components/crm/forms";

export default function CompaniesPage() {
  const { can, org } = useSession();
  const router = useRouter();
  const { nameOf } = useMembers();
  const [q, setQ] = useState("");
  const [type, setType] = useState("");
  const [creating, setCreating] = useState(false);
  const search = useDebounced(q);
  const list = usePaged<Company>(`/companies${qs({ q: search, account_type: type })}`);

  return (
    <>
      <PageHeader
        title="Companies"
        description="Customer and prospect accounts, with their tax details, contacts and deals."
        actions={
          <>
            {can("crm:export") ? <ExportButton entity="companies" /> : null}
            {can("company:write") ? (
              <Button variant="primary" onClick={() => setCreating(true)}>
                New company
              </Button>
            ) : null}
          </>
        }
      />
      <div className={s.toolbar}>
        <Input
          className={s.search}
          type="search"
          placeholder="Search name, tax ID, website"
          aria-label="Search companies"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <Select aria-label="Account type" value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">All accounts</option>
          <option value="customer">Customers</option>
          <option value="prospect">Prospects</option>
          <option value="partner">Partners</option>
          <option value="other">Other</option>
        </Select>
      </div>
      {list.error ? <Alert>{list.error.message}</Alert> : null}
      {list.loading && !list.items.length ? (
        <Loading />
      ) : !list.items.length ? (
        <EmptyState
          title={q || type ? "No matching companies" : "No companies yet"}
          body={
            q || type
              ? "Try a different search."
              : "Companies are created when you convert a lead, or you can add one directly."
          }
          action={
            can("company:write") && !q && !type ? (
              <Button variant="primary" onClick={() => setCreating(true)}>
                New company
              </Button>
            ) : undefined
          }
        />
      ) : (
        <Table
          label="Companies"
          head={
            <tr>
              <th>Company</th>
              <th>Tax ID</th>
              <th>Location</th>
              <th>Type</th>
              <th className="num">Contacts</th>
              <th className="num">Open deals</th>
              <th>Owner</th>
            </tr>
          }
        >
          {list.items.map((c) => (
            <tr key={c.id}>
              <td>
                <Link href={`/companies/${c.id}`} className={s.cellMain}>
                  {c.name}
                </Link>
                <span className={s.cellSub}>
                  {c.industry ?? c.domain ?? ""} <TagList tags={c.tags} />
                </span>
              </td>
              <td style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>
                {c.tax_id ?? <span className="muted">—</span>}
              </td>
              <td>
                {[
                  regionLabel(c.country, c.region_code),
                  c.country !== org?.country ? countryName(c.country) : null,
                ]
                  .filter(Boolean)
                  .join(", ") || <span className="muted">—</span>}
              </td>
              <td>
                <Badge
                  tone={
                    c.account_type === "customer"
                      ? "success"
                      : c.account_type === "prospect"
                        ? "info"
                        : "neutral"
                  }
                >
                  {c.account_type.charAt(0).toUpperCase() + c.account_type.slice(1)}
                </Badge>
              </td>
              <td className="num">{c.contact_count ?? 0}</td>
              <td className="num">{c.open_deal_count ?? 0}</td>
              <td>{nameOf(c.owner_member_id)}</td>
            </tr>
          ))}
        </Table>
      )}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={() => void list.loadMore()} />
      <CompanyDialog
        open={creating}
        onClose={() => setCreating(false)}
        onSaved={(c) => router.push(`/companies/${c.id}`)}
      />
    </>
  );
}
