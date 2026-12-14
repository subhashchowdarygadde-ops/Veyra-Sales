"use client";

import { useState, type FormEvent } from "react";
import { apiPost, apiPut } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useResource } from "@/lib/use-resource";
import { useSubmit } from "@/lib/use-submit";
import {
  Actions,
  Alert,
  Button,
  Dialog,
  EmptyState,
  Field,
  Input,
  Loading,
  PageHeader,
  Table,
} from "@/components/ui";

interface Team {
  id: string;
  name: string;
  members: { member_id: string; is_manager: boolean }[];
}
interface Member {
  id: string;
  name: string;
  status: string;
}

export default function TeamsPage() {
  const { can } = useSession();
  const teams = useResource<Team[]>("/teams");
  const members = useResource<Member[]>(can("member:read") ? "/members" : null);
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [editing, setEditing] = useState<Team | null>(null);
  const [selection, setSelection] = useState<Record<string, { on: boolean; manager: boolean }>>({});
  const { busy, error, fieldErrors, run } = useSubmit();
  const manage = can("team:manage");
  const memberName = (id: string) => members.data?.find((m) => m.id === id)?.name ?? "Unknown";

  async function onCreate(e: FormEvent) {
    e.preventDefault();
    if (await run(() => apiPost("/teams", { name }))) {
      setCreateOpen(false);
      setName("");
      await teams.reload();
    }
  }
  function openEdit(team: Team) {
    setSelection(
      Object.fromEntries(team.members.map((m) => [m.member_id, { on: true, manager: m.is_manager }])),
    );
    setEditing(team);
  }
  async function saveMembers() {
    if (!editing) return;
    const list = Object.entries(selection)
      .filter(([, v]) => v.on)
      .map(([member_id, v]) => ({ member_id, is_manager: v.manager }));
    if (await run(() => apiPut(`/teams/${editing.id}/members`, { members: list }))) {
      setEditing(null);
      await teams.reload();
    }
  }

  return (
    <>
      <PageHeader
        title="Teams"
        description="Teams decide which records people with team-level access can see."
        actions={
          manage ? (
            <Button variant="primary" onClick={() => setCreateOpen(true)}>
              New team
            </Button>
          ) : null
        }
      />
      {teams.loading ? (
        <Loading />
      ) : !teams.data?.length ? (
        <EmptyState
          title="No teams yet"
          body="Create teams such as North Sales or Enterprise to give managers visibility of their team's deals."
          action={
            manage ? (
              <Button variant="primary" onClick={() => setCreateOpen(true)}>
                New team
              </Button>
            ) : null
          }
        />
      ) : (
        <Table
          label="Teams"
          head={
            <tr>
              <th>Team</th>
              <th>Members</th>
              <th />
            </tr>
          }
        >
          {teams.data.map((t) => (
            <tr key={t.id}>
              <td>{t.name}</td>
              <td className="muted">
                {t.members.length
                  ? t.members
                      .map((m) => `${memberName(m.member_id)}${m.is_manager ? " (manager)" : ""}`)
                      .join(", ")
                  : "No members"}
              </td>
              <td style={{ textAlign: "right" }}>
                {manage ? (
                  <Button variant="ghost" onClick={() => openEdit(t)}>
                    Edit members
                  </Button>
                ) : null}
              </td>
            </tr>
          ))}
        </Table>
      )}
      <Dialog open={createOpen} title="New team" onClose={() => setCreateOpen(false)}>
        <form onSubmit={onCreate} noValidate>
          {error ? <Alert>{error}</Alert> : null}
          <Field label="Team name" htmlFor="team_name" error={fieldErrors.name}>
            <Input id="team_name" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Actions>
            <Button type="button" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={busy}>
              Create team
            </Button>
          </Actions>
        </form>
      </Dialog>
      <Dialog open={!!editing} title={`Members of ${editing?.name ?? ""}`} onClose={() => setEditing(null)}>
        {error ? <Alert>{error}</Alert> : null}
        <div style={{ display: "grid", gap: 8, marginBottom: 16, maxHeight: 320, overflowY: "auto" }}>
          {members.data
            ?.filter((m) => m.status === "active")
            .map((m) => {
              const v = selection[m.id] ?? { on: false, manager: false };
              return (
                <div
                  key={m.id}
                  style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}
                >
                  <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
                    <input
                      type="checkbox"
                      checked={v.on}
                      onChange={(e) => setSelection({ ...selection, [m.id]: { ...v, on: e.target.checked } })}
                    />
                    {m.name}
                  </label>
                  <label
                    className="muted"
                    style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}
                  >
                    <input
                      type="checkbox"
                      disabled={!v.on}
                      checked={v.manager}
                      onChange={(e) =>
                        setSelection({ ...selection, [m.id]: { ...v, manager: e.target.checked } })
                      }
                    />
                    Manager
                  </label>
                </div>
              );
            })}
        </div>
        <Actions>
          <Button onClick={() => setEditing(null)}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={() => void saveMembers()}>
            Save
          </Button>
        </Actions>
      </Dialog>
    </>
  );
}
