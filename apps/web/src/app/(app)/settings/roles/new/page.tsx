"use client";

import { useRouter } from "next/navigation";
import { apiPost } from "@/lib/api";
import type { Catalogue, Role } from "@/lib/access";
import { useSession } from "@/lib/session";
import { useResource } from "@/lib/use-resource";
import { Alert, Loading, PageHeader } from "@/components/ui";
import { RoleWizard } from "@/components/access/role-wizard";

export default function NewRolePage() {
  const router = useRouter();
  const { can } = useSession();
  const catalogue = useResource<Catalogue>("/access/catalogue");
  const roles = useResource<Role[]>("/roles");
  if (catalogue.loading || roles.loading) return <Loading />;
  if (!can("role:manage")) return <Alert>You don’t have permission to create roles.</Alert>;
  if (!catalogue.data) return <Alert>{catalogue.error?.message ?? "Could not load permissions."}</Alert>;
  return (
    <>
      <PageHeader title="Create a role" description="Five short steps. Nothing changes until you save." />
      <RoleWizard
        catalogue={catalogue.data}
        roles={roles.data ?? []}
        onCancel={() => router.push("/settings/roles")}
        onSave={async (draft) => {
          await apiPost<Role>("/roles", draft);
          router.push("/settings/roles");
        }}
      />
    </>
  );
}
