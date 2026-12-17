"use client";

import { useMemo, useState } from "react";
import { apiDelete, apiPatch, apiPost } from "@/lib/api";
import { formatDate, formatTimestamp } from "@/lib/format";
import {
  INVITATION_STATUS,
  type Directory,
  type DirectoryMember,
  type Invitation,
  type InvitationStatus,
  type Role,
} from "@/lib/access";
import { useDebounced, qs } from "@/lib/use-paged";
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
  Loading,
  PageHeader,
  Select,
  Table,
  Tabs,
} from "@/components/ui";
import { InviteDialog } from "@/components/access/invite-dialog";
import s from "@/components/access/access.module.css";

type Tab = "users" | "invitations";
type InvFilter = "open" | InvitationStatus | "all";
const PAGE_SIZE = 25;

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join("");

/** Settings → Users & Access: active users and invitations. */
export default function UsersAccessPage() {
  const { can } = useSession();
  const [tab, setTab] = useState<Tab>("users");
  const [inviteOpen, setInviteOpen] = useState(false);
  const roles = useResource<Role[]>(can("role:read") ? "/roles" : null);
  const openInvitations = useResource<Invitation[]>("/invitations");
  const canInvite = can("member:invite");
  const activeRoles = (roles.data ?? []).filter((r) => r.status === "active");

  return (
    <>
      <PageHeader
        title="Users & Access"
        description="Everyone in your organization, their role, and the invitations you've sent."
        actions={
          canInvite ? (
            <Button variant="primary" onClick={() => setInviteOpen(true)}>
              Invite users
            </Button>
          ) : null
        }
      />
      <Tabs
        label="Users and invitations"
        value={tab}
        onChange={setTab}
        options={[
          { value: "users", label: "Active users" },
          { value: "invitations", label: "Invitations", count: openInvitations.data?.length },
        ]}
      />
      {tab === "users" ? (
        <UsersTab roles={roles.data ?? []} />
      ) : (
        <InvitationsTab onChanged={() => void openInvitations.reload()} />
      )}
      <InviteDialog
        open={inviteOpen}
        roles={activeRoles}
        onClose={() => setInviteOpen(false)}
        onSent={() => void openInvitations.reload()}
      />
    </>
  );
}

function UsersTab({ roles }: { roles: Role[] }) {
  const { me, can } = useSession();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<"" | "active" | "disabled">("active");
  const [roleId, setRoleId] = useState("");
  const [page, setPage] = useState(1);
  const q = useDebounced(search);
  const path = `/members/directory${qs({ search: q || undefined, status: status || undefined, role_id: roleId || undefined, page, limit: PAGE_SIZE })}`;
  const dir = useResource<Directory>(path);
  const [pending, setPending] = useState<
    | { kind: "role"; member: DirectoryMember; role: Role }
    | { kind: "status"; member: DirectoryMember; to: "active" | "disabled" }
    | null
  >(null);
  const { busy, error, run } = useSubmit();
  const canManage = can("member:manage");
  const activeRoles = roles.filter((r) => r.status === "active");
  const pages = dir.data ? Math.max(1, Math.ceil(dir.data.total / PAGE_SIZE)) : 1;

  async function apply() {
    if (!pending) return;
    const ok = await run(() =>
      apiPatch(
        `/members/${pending.member.id}`,
        pending.kind === "role" ? { role_ids: [pending.role.id] } : { status: pending.to },
      ),
    );
    if (ok) {
      setPending(null);
      await dir.reload();
    }
  }

  return (
    <>
      <div className={s.filters}>
        <Field label="Search" htmlFor="user_search">
          <Input
            id="user_search"
            type="search"
            placeholder="Name or email"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
          />
        </Field>
        <Field label="Status" htmlFor="user_status">
          <Select
            id="user_status"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value as typeof status);
              setPage(1);
            }}
          >
            <option value="active">Active{dir.data ? ` (${dir.data.counts.active})` : ""}</option>
            <option value="disabled">Deactivated{dir.data ? ` (${dir.data.counts.disabled})` : ""}</option>
            <option value="">Everyone</option>
          </Select>
        </Field>
        <Field label="Role" htmlFor="user_role">
          <Select
            id="user_role"
            value={roleId}
            onChange={(e) => {
              setRoleId(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All roles</option>
            {roles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      {error && !pending ? <Alert>{error}</Alert> : null}
      {dir.error ? <Alert>{dir.error.message}</Alert> : null}
      {dir.loading && !dir.data ? (
        <Loading />
      ) : (
        <Table
          label="Users"
          head={
            <tr>
              <th>Name</th>
              <th>Email</th>
              <th>Role</th>
              <th>Status</th>
              <th>Added</th>
              <th>Last sign-in</th>
              <th />
            </tr>
          }
        >
          {dir.data?.items.map((m) => {
            const isMe = m.user_id === me.user.id;
            const current = m.roles[0];
            return (
              <tr key={m.id}>
                <td>
                  <span className={s.person}>
                    <span className={s.avatar} aria-hidden>
                      {initials(m.name)}
                    </span>
                    <span>
                      {m.name}
                      {isMe ? <span className="muted"> (you)</span> : null}
                    </span>
                  </span>
                </td>
                <td className="muted">{m.email}</td>
                <td>
                  {canManage && !isMe && m.status === "active" && activeRoles.length ? (
                    <Select
                      aria-label={`Role for ${m.name}`}
                      value={current?.id ?? ""}
                      onChange={(e) => {
                        const role = roles.find((r) => r.id === e.target.value);
                        if (role) setPending({ kind: "role", member: m, role });
                      }}
                    >
                      {current && !activeRoles.some((r) => r.id === current.id) ? (
                        <option value={current.id}>{current.name}</option>
                      ) : null}
                      {activeRoles.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </Select>
                  ) : (
                    m.roles.map((r) => r.name).join(", ")
                  )}
                </td>
                <td>
                  {m.status === "active" ? <Badge tone="success">Active</Badge> : <Badge>Deactivated</Badge>}
                </td>
                <td className="muted">{formatDate(m.joined_at)}</td>
                <td className="muted">{m.last_login_at ? formatTimestamp(m.last_login_at) : "Not yet"}</td>
                <td style={{ textAlign: "right" }}>
                  {canManage && !isMe ? (
                    <Button
                      variant={m.status === "active" ? "danger" : "secondary"}
                      onClick={() =>
                        setPending({
                          kind: "status",
                          member: m,
                          to: m.status === "active" ? "disabled" : "active",
                        })
                      }
                    >
                      {m.status === "active" ? "Deactivate" : "Reactivate"}
                    </Button>
                  ) : null}
                </td>
              </tr>
            );
          })}
        </Table>
      )}
      {dir.data && !dir.data.items.length ? <p className="muted">No users match these filters.</p> : null}
      {dir.data && dir.data.total > PAGE_SIZE ? (
        <div className={s.pager}>
          <span>
            {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, dir.data.total)} of {dir.data.total}
          </span>
          <Button variant="ghost" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            Previous
          </Button>
          <Button variant="ghost" disabled={page >= pages} onClick={() => setPage(page + 1)}>
            Next
          </Button>
        </div>
      ) : null}

      <Dialog
        open={Boolean(pending)}
        title={
          pending?.kind === "role"
            ? "Change role"
            : pending?.kind === "status" && pending.to === "disabled"
              ? "Deactivate user"
              : "Reactivate user"
        }
        onClose={() => setPending(null)}
      >
        {pending ? (
          <>
            {error ? <Alert>{error}</Alert> : null}
            <p>
              {pending.kind === "role" ? (
                <>
                  Change <strong>{pending.member.name}</strong>’s role from{" "}
                  <strong>{pending.member.roles[0]?.name ?? "none"}</strong> to{" "}
                  <strong>{pending.role.name}</strong>? Their access changes straight away.
                </>
              ) : pending.to === "disabled" ? (
                <>
                  <strong>{pending.member.name}</strong> will lose access to this organization immediately.
                  Their records stay as they are, and you can reactivate them later.
                </>
              ) : (
                <>
                  <strong>{pending.member.name}</strong> will get access again with the role{" "}
                  <strong>{pending.member.roles[0]?.name}</strong>.
                </>
              )}
            </p>
            <Actions>
              <Button onClick={() => setPending(null)}>Cancel</Button>
              <Button
                variant={pending.kind === "status" && pending.to === "disabled" ? "danger" : "primary"}
                loading={busy}
                onClick={() => void apply()}
              >
                {pending.kind === "role"
                  ? "Change role"
                  : pending.to === "disabled"
                    ? "Deactivate"
                    : "Reactivate"}
              </Button>
            </Actions>
          </>
        ) : null}
      </Dialog>
    </>
  );
}

function InvitationsTab({ onChanged }: { onChanged: () => void }) {
  const { can } = useSession();
  const [filter, setFilter] = useState<InvFilter>("open");
  const [search, setSearch] = useState("");
  const q = useDebounced(search);
  const list = useResource<Invitation[]>(`/invitations${qs({ status: filter, search: q || undefined })}`);
  const all = useResource<Invitation[]>("/invitations?status=all");
  const { busy, error, run } = useSubmit();
  const [notice, setNotice] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<Invitation | null>(null);
  const canInvite = can("member:invite");

  const counts = useMemo(() => {
    const c: Record<string, number> = { open: 0, pending: 0, expired: 0, accepted: 0, revoked: 0, all: 0 };
    for (const i of all.data ?? []) {
      c[i.status]!++;
      c.all!++;
      if (i.status === "pending" || i.status === "expired") c.open!++;
    }
    return c;
  }, [all.data]);

  async function refresh() {
    await Promise.all([list.reload(), all.reload()]);
    onChanged();
  }
  async function resend(i: Invitation) {
    setNotice(null);
    const res = await run(() => apiPost<{ accept_url?: string }>(`/invitations/${i.id}/resend`));
    if (res) {
      setNotice(
        res.accept_url
          ? `A new invitation was sent to ${i.email}. Development link: ${res.accept_url}`
          : `A new invitation was sent to ${i.email}. The earlier link no longer works.`,
      );
      await refresh();
    }
  }
  async function revoke() {
    if (!revoking) return;
    const ok = await run(() => apiDelete(`/invitations/${revoking.id}`).then(() => true));
    if (ok) {
      setNotice(`The invitation for ${revoking.email} was revoked. Its link no longer works.`);
      setRevoking(null);
      await refresh();
    }
  }

  return (
    <>
      <div className={s.filters}>
        <Tabs
          label="Invitation status"
          value={filter}
          onChange={setFilter}
          options={[
            { value: "open", label: "Open", count: counts.open },
            { value: "pending", label: "Pending", count: counts.pending },
            { value: "expired", label: "Expired", count: counts.expired },
            { value: "accepted", label: "Accepted", count: counts.accepted },
            { value: "revoked", label: "Revoked", count: counts.revoked },
            { value: "all", label: "All", count: counts.all },
          ]}
        />
        <span className={s.spacer} />
        <Input
          type="search"
          aria-label="Search invitations"
          placeholder="Search email or name"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      {error && !revoking ? <Alert>{error}</Alert> : null}
      {list.loading && !list.data ? (
        <Loading />
      ) : (
        <Table
          label="Invitations"
          head={
            <tr>
              <th>Invitee</th>
              <th>Role</th>
              <th>Sent</th>
              <th>Status</th>
              <th>Expires</th>
              <th>Invited by</th>
              <th />
            </tr>
          }
        >
          {list.data?.map((i) => {
            const st = INVITATION_STATUS[i.status];
            return (
              <tr key={i.id}>
                <td>
                  {i.email}
                  {i.name ? <div className={s.small}>{i.name}</div> : null}
                </td>
                <td>{i.role_name}</td>
                <td className="muted">
                  {formatDate(i.last_sent_at)}
                  {i.send_count > 1 ? <div className={s.small}>Sent {i.send_count} times</div> : null}
                </td>
                <td>
                  <Badge tone={st.tone}>{st.label}</Badge>
                  {i.status === "accepted" && i.accepted_at ? (
                    <div className={s.small}>
                      {formatDate(i.accepted_at)}
                      {i.accepted_by_name ? ` by ${i.accepted_by_name}` : ""}
                    </div>
                  ) : null}
                </td>
                <td className="muted">
                  {i.status === "pending" || i.status === "expired" ? formatTimestamp(i.expires_at) : "—"}
                </td>
                <td className="muted">{i.invited_by_name}</td>
                <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                  {canInvite && (i.status === "pending" || i.status === "expired") ? (
                    <>
                      <Button variant="ghost" disabled={busy} onClick={() => void resend(i)}>
                        Resend
                      </Button>
                      <Button variant="ghost" onClick={() => setRevoking(i)}>
                        Revoke
                      </Button>
                    </>
                  ) : null}
                </td>
              </tr>
            );
          })}
        </Table>
      )}
      {list.data && !list.data.length ? <p className="muted">No invitations here.</p> : null}
      <Dialog open={Boolean(revoking)} title="Revoke invitation" onClose={() => setRevoking(null)}>
        {error ? <Alert>{error}</Alert> : null}
        <p>
          The link sent to <strong>{revoking?.email}</strong> will stop working. You can invite them again
          later.
        </p>
        <Actions>
          <Button onClick={() => setRevoking(null)}>Cancel</Button>
          <Button variant="danger" loading={busy} onClick={() => void revoke()}>
            Revoke invitation
          </Button>
        </Actions>
      </Dialog>
    </>
  );
}
