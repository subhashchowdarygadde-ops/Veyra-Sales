"use client";

import { useState, type FormEvent } from "react";
import { formatTimestamp } from "@/lib/format";
import { apiDelete, apiPatch, apiPost } from "@/lib/api";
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
} from "@/components/ui";

interface Member {
  id: string;
  user_id: string;
  email: string;
  name: string;
  status: "active" | "disabled";
  roles: { id: string; key: string; name: string }[];
}
interface Role {
  id: string;
  key: string;
  name: string;
}
interface Invitation {
  id: string;
  email: string;
  role_name: string;
  expires_at: string;
}

export default function MembersPage() {
  const { me, can } = useSession();
  const members = useResource<Member[]>("/members");
  const roles = useResource<Role[]>(can("role:read") ? "/roles" : null);
  const invitations = useResource<Invitation[]>("/invitations");
  const [inviteOpen, setInviteOpen] = useState(false);
  const [invite, setInvite] = useState({ email: "", role_id: "" });
  const [acceptUrl, setAcceptUrl] = useState<string | null>(null);
  const { busy, error, fieldErrors, run } = useSubmit();
  const canInvite = can("member:invite");
  const canManage = can("member:manage");

  async function onInvite(e: FormEvent) {
    e.preventDefault();
    const res = await run(() => apiPost<{ accept_url: string }>("/invitations", invite));
    if (res) {
      setAcceptUrl(res.accept_url);
      setInvite({ email: "", role_id: "" });
      await invitations.reload();
    }
  }
  async function changeRole(member: Member, roleId: string) {
    await run(() => apiPatch(`/members/${member.id}`, { role_ids: [roleId] }));
    await members.reload();
  }
  async function toggleStatus(member: Member) {
    await run(() =>
      apiPatch(`/members/${member.id}`, { status: member.status === "active" ? "disabled" : "active" }),
    );
    await members.reload();
  }
  async function revoke(id: string) {
    await run(() => apiDelete(`/invitations/${id}`));
    await invitations.reload();
  }

  return (
    <>
      <PageHeader
        title="Users"
        description="People in this organization and what they can access."
        actions={
          canInvite ? (
            <Button
              variant="primary"
              onClick={() => {
                setAcceptUrl(null);
                setInviteOpen(true);
              }}
            >
              Invite user
            </Button>
          ) : null
        }
      />
      {error && !inviteOpen ? <Alert>{error}</Alert> : null}
      {members.loading ? (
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
              <th />
            </tr>
          }
        >
          {members.data?.map((m) => {
            const isMe = m.user_id === me.user.id;
            return (
              <tr key={m.id}>
                <td>
                  {m.name}
                  {isMe ? <span className="muted"> (you)</span> : null}
                </td>
                <td className="muted">{m.email}</td>
                <td>
                  {canManage && roles.data && !isMe ? (
                    <Select
                      aria-label={`Role for ${m.name}`}
                      value={m.roles[0]?.id ?? ""}
                      onChange={(e) => void changeRole(m, e.target.value)}
                    >
                      {roles.data.map((r) => (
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
                  {m.status === "active" ? <Badge tone="success">Active</Badge> : <Badge>Disabled</Badge>}
                </td>
                <td style={{ textAlign: "right" }}>
                  {canManage && !isMe ? (
                    <Button
                      variant={m.status === "active" ? "danger" : "secondary"}
                      onClick={() => void toggleStatus(m)}
                    >
                      {m.status === "active" ? "Disable" : "Enable"}
                    </Button>
                  ) : null}
                </td>
              </tr>
            );
          })}
        </Table>
      )}

      {invitations.data?.length ? (
        <>
          <h2 style={{ margin: "32px 0 12px" }}>Pending invitations</h2>
          <Table
            label="Pending invitations"
            head={
              <tr>
                <th>Email</th>
                <th>Role</th>
                <th>Expires</th>
                <th />
              </tr>
            }
          >
            {invitations.data.map((i) => (
              <tr key={i.id}>
                <td>{i.email}</td>
                <td>{i.role_name}</td>
                <td className="muted">{formatTimestamp(i.expires_at)}</td>
                <td style={{ textAlign: "right" }}>
                  {canInvite ? (
                    <Button variant="ghost" onClick={() => void revoke(i.id)}>
                      Revoke
                    </Button>
                  ) : null}
                </td>
              </tr>
            ))}
          </Table>
        </>
      ) : null}

      <Dialog open={inviteOpen} title="Invite a user" onClose={() => setInviteOpen(false)}>
        {acceptUrl ? (
          <>
            <Alert tone="success">
              Invitation created. Share this link with them; it expires in 72 hours.
            </Alert>
            <Field label="Invitation link" htmlFor="accept_url">
              <Input id="accept_url" readOnly value={acceptUrl} onFocus={(e) => e.currentTarget.select()} />
            </Field>
            <Actions>
              <Button onClick={() => void navigator.clipboard?.writeText(acceptUrl)}>Copy link</Button>
              <Button variant="primary" onClick={() => setInviteOpen(false)}>
                Done
              </Button>
            </Actions>
          </>
        ) : (
          <form onSubmit={onInvite} noValidate>
            {error ? <Alert>{error}</Alert> : null}
            <Field label="Email" htmlFor="invite_email" error={fieldErrors.email}>
              <Input
                id="invite_email"
                type="email"
                value={invite.email}
                onChange={(e) => setInvite({ ...invite, email: e.target.value })}
              />
            </Field>
            <Field label="Role" htmlFor="invite_role" error={fieldErrors.role_id}>
              <Select
                id="invite_role"
                value={invite.role_id}
                onChange={(e) => setInvite({ ...invite, role_id: e.target.value })}
              >
                <option value="">Choose a role</option>
                {roles.data?.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Actions>
              <Button type="button" onClick={() => setInviteOpen(false)}>
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                loading={busy}
                disabled={!invite.email || !invite.role_id}
              >
                Create invitation
              </Button>
            </Actions>
          </form>
        )}
      </Dialog>
    </>
  );
}
