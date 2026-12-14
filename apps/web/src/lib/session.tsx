"use client";

import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { ApiError, apiGet, apiPost } from "./api";

export interface Me {
  user: { id: string; email: string; name: string };
  active_organization_id: string | null;
  organizations: { id: string; slug: string; display_name: string }[];
}
export type Permissions = Record<string, "own" | "team" | "all" | null>;

interface SessionValue {
  me: Me;
  permissions: Permissions;
  can(permission: string): boolean;
  refresh(): Promise<void>;
  switchOrganization(id: string): Promise<void>;
  signOut(): Promise<void>;
}

const SessionContext = createContext<SessionValue | null>(null);

/**
 * Loads the signed-in user and their permissions in the active organization.
 * Permissions only drive what the UI shows; the API enforces every check again.
 */
export function SessionProvider({
  children,
  requireOrganization = true,
}: {
  children: ReactNode;
  requireOrganization?: boolean;
}) {
  const router = useRouter();
  const [state, setState] = useState<{ me: Me; permissions: Permissions } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const me = await apiGet<Me>("/me");
      if (!me.active_organization_id) {
        if (requireOrganization) {
          router.replace("/onboarding");
          return;
        }
        setState({ me, permissions: {} });
        return;
      }
      const permissions = await apiGet<Permissions>("/me/permissions");
      setState({ me, permissions });
    } catch (e) {
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) router.replace("/login");
      else
        setFailure(
          e instanceof ApiError
            ? e.message
            : "Could not reach VEYRA Sales. Check your connection and reload.",
        );
    }
  }, [router, requireOrganization]);

  useEffect(() => {
    void load();
  }, [load]);

  if (failure) {
    return (
      <div role="alert" style={{ padding: 32, color: "var(--danger-600)" }}>
        {failure}
      </div>
    );
  }
  if (!state) return null;

  const value: SessionValue = {
    ...state,
    can: (p) => p in state.permissions,
    refresh: load,
    async switchOrganization(id) {
      await apiPost("/session/organization", { organization_id: id });
      window.location.assign("/dashboard");
    },
    async signOut() {
      await apiPost("/auth/logout");
      window.location.assign("/login");
    },
  };
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession must be used inside SessionProvider");
  return ctx;
}
