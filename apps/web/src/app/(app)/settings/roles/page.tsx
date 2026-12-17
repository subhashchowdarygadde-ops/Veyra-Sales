"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { apiDelete, apiPost } from "@/lib/api";
import { summarize, type Catalogue, type Role } from "@/lib/access";
import { useSession } from "@/lib/session";
import { useResource } from "@/lib/use-resource";
import { useSubmit } from "@/lib/use-submit";
import {
  Alert,
  Badge,
  Button,
  ButtonLink,
  Dialog,
  Actions,
  Input,
  Loading,
  PageHeader,
  Tabs,
} from "@/components/ui";
import s from "@/components/access/access.module.css";

type Filter = "active" | "inactive" | "all";

/** Settings → Roles & Permissions: every role with what it allows and who holds it. */
export default function RolesPage() {
  const router = useRouter();
  const { can } = useSession();
  const roles = useResource<Role[]>("/roles");
  const catalogue = useResource<Catalogue>("/access/catalogue");
  const [filter, setFilter] = useState<Filter>("active");
  const [search, setSearch] = useState("");
  const [confirm, setConfirm] = useState<{ role: Role; action: "deactivate" | "delete" } | null>(null);
  const { busy, error, run } = useSubmit();
  const canManage = can("role:manage");

  const list = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (roles.data ?? []).filter(
      (r) =>
        (filter === "all" || r.status === filter) &&
        (!q || r.name.toLowerCase().includes(q) || r.description.toLowerCase().includes(q)),
    );
  }, [roles.data, filter, search]);

  async function duplicate(role: Role) {
    const copy = await run(() => apiPost<Role>(`/roles/${role.id}/duplicate`, {}));
    if (copy) router.push(`/settings/roles/${copy.id}`);
  }
  async function reactivate(role: Role) {
    if (await run(() => apiPost(`/roles/${role.id}/reactivate`))) await roles.reload();
  }
  async function confirmAction() {
    if (!confirm) return;
    const { role, action } = confirm;
    const ok = await run(() =>
      action === "delete"
        ? apiDelete(`/roles/${role.id}`).then(() => true)
        : apiPost(`/roles/${role.id}/deactivate`),
    );
    if (ok) {
      setConfirm(null);
      await roles.reload();
    }
  }

  if (roles.loading || catalogue.loading) return <Loading />;
  const count = (f: Filter) => (roles.data ?? []).filter((r) => f === "all" || r.status === f).length;

  return (
    <>
      <PageHeader
        title="Roles & Permissions"
        description="Roles decide what people can see and do. Create roles that match how your organization works."
        actions={
          canManage ? (
            <ButtonLink variant="primary" href="/settings/roles/new">
              Create role
            </ButtonLink>
          ) : null
        }
      />
      {roles.error ? <Alert>{roles.error.message}</Alert> : null}
      {error && !confirm ? <Alert>{error}</Alert> : null}
      <div className={s.toolbar}>
        <Tabs
          label="Show roles"
          value={filter}
          onChange={setFilter}
          options={[
            { value: "active", label: "Active", count: count("active") },
            { value: "inactive", label: "Deactivated", count: count("inactive") },
            { value: "all", label: "All", count: count("all") },
          ]}
        />
        <span className={s.spacer} />
        <Input
          type="search"
          placeholder="Search roles"
          aria-label="Search roles"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      <div className={s.roleGrid}>
        {list.map((role) => {
          const lines = catalogue.data ? summarize(catalogue.data, role.grants) : [];
          const editable = canManage && !role.is_system;
          return (
            <article
              key={role.id}
              className={[s.roleCard, role.status === "inactive" && s.roleCardInactive]
                .filter(Boolean)
                .join(" ")}
              aria-label={role.name}
            >
              <div className={s.roleCardHead}>
                <h3>
                  <Link href={`/settings/roles/${role.id}`}>{role.name}</Link>
                </h3>
                <span className={s.spacer} />
                {role.is_system ? <Badge>Full access</Badge> : null}
                {role.status === "inactive" ? <Badge tone="warning">Deactivated</Badge> : null}
              </div>
              {role.description ? (
                <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                  {role.description}
                </p>
              ) : null}
              <div className={s.roleMeta}>
                <span>
                  {role.member_count} {role.member_count === 1 ? "user" : "users"}
                </span>
                {role.open_invitation_count ? <span>· {role.open_invitation_count} invited</span> : null}
                <span>· {role.is_system ? "Every module" : `${lines.length} modules`}</span>
              </div>
              {!role.is_system ? (
                <div className={s.chips}>
                  {lines.slice(0, 6).map((l) => (
                    <span key={l.module.key} className={s.chip}>
                      {l.module.label}
                    </span>
                  ))}
                  {lines.length > 6 ? <span className={s.chip}>+{lines.length - 6} more</span> : null}
                </div>
              ) : null}
              <div className={s.roleCardActions}>
                <ButtonLink href={`/settings/roles/${role.id}`}>{editable ? "Edit" : "View"}</ButtonLink>
                {canManage ? (
                  <Button variant="ghost" onClick={() => void duplicate(role)} disabled={busy}>
                    Duplicate
                  </Button>
                ) : null}
                {editable && role.status === "active" ? (
                  <Button variant="ghost" onClick={() => setConfirm({ role, action: "deactivate" })}>
                    Deactivate
                  </Button>
                ) : null}
                {editable && role.status === "inactive" ? (
                  <>
                    <Button variant="ghost" onClick={() => void reactivate(role)}>
                      Reactivate
                    </Button>
                    <Button variant="danger" onClick={() => setConfirm({ role, action: "delete" })}>
                      Delete
                    </Button>
                  </>
                ) : null}
              </div>
            </article>
          );
        })}
      </div>
      {!list.length ? <p className="muted">No roles match.</p> : null}

      <Dialog
        open={Boolean(confirm)}
        title={confirm?.action === "delete" ? "Delete role" : "Deactivate role"}
        onClose={() => setConfirm(null)}
      >
        {confirm ? (
          <>
            {error ? <Alert>{error}</Alert> : null}
            {confirm.role.member_count > 0 ? (
              <Alert tone="info">
                {confirm.role.member_count} {confirm.role.member_count === 1 ? "person has" : "people have"}{" "}
                the role “{confirm.role.name}”. Move them to another role on Users &amp; Access first.
              </Alert>
            ) : (
              <p>
                {confirm.action === "delete"
                  ? `“${confirm.role.name}” will be removed for good. Roles that were used in past invitations can only be deactivated.`
                  : `“${confirm.role.name}” will no longer be offered when inviting people or changing roles. You can reactivate it later.`}
              </p>
            )}
            <Actions>
              <Button onClick={() => setConfirm(null)}>Cancel</Button>
              <Button
                variant="danger"
                loading={busy}
                disabled={confirm.role.member_count > 0}
                onClick={() => void confirmAction()}
              >
                {confirm.action === "delete" ? "Delete role" : "Deactivate role"}
              </Button>
            </Actions>
          </>
        ) : null}
      </Dialog>
    </>
  );
}
