"use client";

import { useResource } from "@/lib/use-resource";
import { Alert, Badge, Loading, PageHeader, Table } from "@/components/ui";

interface Role {
  id: string;
  key: string;
  name: string;
  description: string;
  is_system: boolean;
  grants: { permission: string; scope: "own" | "team" | "all" | null }[];
}

const SCOPE_LABEL = { own: "Own records", team: "Team records", all: "All records" } as const;

/** Read-only view of roles in Phase 1; custom-role editing UI follows (the API already supports it). */
export default function RolesPage() {
  const { data, loading, error } = useResource<Role[]>("/roles");
  if (loading) return <Loading />;
  return (
    <>
      <PageHeader
        title="Roles & permissions"
        description="What each role can do. Scoped permissions apply to own, team or all records."
      />
      {error ? <Alert>{error.message}</Alert> : null}
      {data?.map((role) => (
        <details
          key={role.id}
          style={{
            marginBottom: 12,
            background: "var(--surface)",
            border: "1px solid var(--border)",
            borderRadius: 6,
            padding: "12px 16px",
          }}
        >
          <summary style={{ cursor: "pointer", display: "flex", gap: 12, alignItems: "center" }}>
            <strong>{role.name}</strong>
            {role.is_system ? <Badge>System</Badge> : <Badge tone="accent">Custom</Badge>}
            <span className="muted" style={{ fontSize: 13 }}>
              {role.description}
            </span>
          </summary>
          <div style={{ marginTop: 12 }}>
            <Table
              label={`${role.name} permissions`}
              head={
                <tr>
                  <th>Permission</th>
                  <th>Access</th>
                </tr>
              }
            >
              {role.grants.map((g) => (
                <tr key={g.permission}>
                  <td style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>{g.permission}</td>
                  <td>{g.scope ? SCOPE_LABEL[g.scope] : "Allowed"}</td>
                </tr>
              ))}
            </Table>
          </div>
        </details>
      ))}
    </>
  );
}
