"use client";

import Link from "next/link";
import { useState } from "react";
import type { Contact } from "@/lib/crm";
import { fullName } from "@/lib/format";
import { useSession } from "@/lib/session";
import { qs, useDebounced, usePaged } from "@/lib/use-paged";
import { Alert, Badge, Button, EmptyState, Input, Loading, PageHeader, Table } from "@/components/ui";
import { ExportButton, LoadMore, TagList, crmStyles as s, useMembers } from "@/components/crm/common";
import { ContactDialog } from "@/components/crm/forms";

export default function ContactsPage() {
  const { can } = useSession();
  const { nameOf } = useMembers();
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<Contact | "new" | null>(null);
  const search = useDebounced(q);
  const list = usePaged<Contact>(`/contacts${qs({ q: search })}`);

  return (
    <>
      <PageHeader
        title="Contacts"
        description="The people you work with at your customers and prospects."
        actions={
          <>
            {can("crm:export") ? <ExportButton entity="contacts" /> : null}
            {can("contact:write") ? (
              <Button variant="primary" onClick={() => setEditing("new")}>
                New contact
              </Button>
            ) : null}
          </>
        }
      />
      <div className={s.toolbar}>
        <Input
          className={s.search}
          type="search"
          placeholder="Search name, email, phone"
          aria-label="Search contacts"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      {list.error ? <Alert>{list.error.message}</Alert> : null}
      {list.loading && !list.items.length ? (
        <Loading />
      ) : !list.items.length ? (
        <EmptyState
          title={q ? "No matching contacts" : "No contacts yet"}
          body={
            q
              ? "Try a different search."
              : "Contacts are created when you convert a lead, or you can add one directly."
          }
        />
      ) : (
        <Table
          label="Contacts"
          head={
            <tr>
              <th>Name</th>
              <th>Company</th>
              <th>Email</th>
              <th>Phone</th>
              <th>Owner</th>
              <th />
            </tr>
          }
        >
          {list.items.map((c) => (
            <tr key={c.id}>
              <td>
                <span className={s.cellMain}>{fullName(c)}</span>
                {c.is_primary ? (
                  <>
                    {" "}
                    <Badge tone="accent">Primary</Badge>
                  </>
                ) : null}
                <span className={s.cellSub}>
                  {c.job_title ?? ""} <TagList tags={c.tags} />
                </span>
              </td>
              <td>
                {c.company_id ? (
                  <Link href={`/companies/${c.company_id}`}>{c.company_name}</Link>
                ) : (
                  <span className="muted">—</span>
                )}
              </td>
              <td>
                {c.email ? <a href={`mailto:${c.email}`}>{c.email}</a> : <span className="muted">—</span>}
              </td>
              <td>{c.phone ?? <span className="muted">—</span>}</td>
              <td>{nameOf(c.owner_member_id)}</td>
              <td style={{ textAlign: "right" }}>
                {can("contact:write") ? (
                  <Button variant="ghost" onClick={() => setEditing(c)} aria-label={`Edit ${fullName(c)}`}>
                    Edit
                  </Button>
                ) : null}
              </td>
            </tr>
          ))}
        </Table>
      )}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={() => void list.loadMore()} />
      <ContactDialog
        open={editing !== null}
        contact={editing && editing !== "new" ? editing : undefined}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          void list.reload();
        }}
      />
    </>
  );
}
