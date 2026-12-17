"use client";

import { useParams, useRouter } from "next/navigation";
import { apiPatch } from "@/lib/api";
import { formatTimestamp } from "@/lib/format";
import type { Catalogue, Role } from "@/lib/access";
import { useSession } from "@/lib/session";
import { useResource } from "@/lib/use-resource";
import { Alert, Badge, ButtonLink, KeyValue, Loading, PageHeader, Panel } from "@/components/ui";
import { RoleSummary, RoleWizard } from "@/components/access/role-wizard";

/** Edit a role (guided), or view it when it is locked or the viewer cannot manage roles. */
export default function RolePage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { can } = useSession();
  const catalogue = useResource<Catalogue>("/access/catalogue");
  const roles = useResource<Role[]>("/roles");
  const role = useResource<Role>(`/roles/${id}`);
  if (catalogue.loading || roles.loading || role.loading) return <Loading />;
  if (role.error || !role.data) return <Alert>{role.error?.message ?? "Role not found"}</Alert>;
  if (!catalogue.data) return <Alert>{catalogue.error?.message ?? "Could not load permissions."}</Alert>;
  const r = role.data;

  if (r.is_system || !can("role:manage")) {
    return (
      <>
        <PageHeader
          title={r.name}
          description={r.description}
          actions={<ButtonLink href="/settings/roles">Back to roles</ButtonLink>}
        />
        {r.is_system ? (
          <Alert tone="info">
            {r.name} always has full access to everything, so it can’t be edited. To make a similar role with
            changes, duplicate it from the roles list.
          </Alert>
        ) : null}
        <Panel title="Details">
          <KeyValue
            items={[
              ["People with this role", String(r.member_count)],
              [
                "Status",
                r.status === "active" ? (
                  <Badge tone="success">Active</Badge>
                ) : (
                  <Badge tone="warning">Deactivated</Badge>
                ),
              ],
              ["Last changed", formatTimestamp(r.updated_at)],
            ]}
          />
        </Panel>
        <Panel title="What this role can do">
          <div style={{ padding: "8px 16px 16px" }}>
            <RoleSummary catalogue={catalogue.data} grants={r.grants} />
          </div>
        </Panel>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title={`Edit role: ${r.name}`}
        description={
          r.member_count
            ? `${r.member_count} ${r.member_count === 1 ? "person has" : "people have"} this role. Saved changes apply to them immediately.`
            : "Nobody has this role yet."
        }
      />
      {r.status === "inactive" ? (
        <Alert tone="info">
          This role is deactivated. Reactivate it from the roles list to assign it again.
        </Alert>
      ) : null}
      <RoleWizard
        catalogue={catalogue.data}
        role={r}
        roles={roles.data ?? []}
        onCancel={() => router.push("/settings/roles")}
        onSave={async (draft) => {
          await apiPatch<Role>(`/roles/${r.id}`, {
            name: draft.name,
            description: draft.description,
            grants: draft.grants,
          });
          router.push("/settings/roles");
        }}
      />
    </>
  );
}
