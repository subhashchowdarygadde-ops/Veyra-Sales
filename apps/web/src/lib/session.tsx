"use client";

import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { getCountryPack, type CountryPack } from "@veyra-sales/country-packs";
import { ApiError, apiGet, apiPost } from "./api";
import { setFormatLocale } from "./format";

export interface Me {
  user: { id: string; email: string; name: string };
  active_organization_id: string | null;
  organizations: { id: string; slug: string; display_name: string }[];
}
export type Permissions = Record<string, "own" | "team" | "all" | null>;

/** The active organization's country settings (GET /organization). */
export interface Organization {
  id: string;
  slug: string;
  legal_name: string;
  display_name: string;
  country: string;
  timezone: string;
  locale: string;
  default_currency: string;
  fy_start_month: number;
  tax_regime: "in_gst" | "vat" | "us_sales_tax" | "none";
  data_region: string;
  status: string;
}

interface SessionValue {
  me: Me;
  permissions: Permissions;
  /** Null only on pages that allow no organization (onboarding). */
  org: Organization | null;
  /** Country pack of the organization: tax labels, address format, numbering, invoice rules. */
  pack: CountryPack;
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
  const [state, setState] = useState<{ me: Me; permissions: Permissions; org: Organization | null } | null>(
    null,
  );
  const [failure, setFailure] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const me = await apiGet<Me>("/me");
      if (!me.active_organization_id) {
        if (requireOrganization) {
          router.replace("/onboarding");
          return;
        }
        setState({ me, permissions: {}, org: null });
        return;
      }
      const [permissions, org] = await Promise.all([
        apiGet<Permissions>("/me/permissions"),
        apiGet<Organization>("/organization"),
      ]);
      setFormatLocale(org.locale, org.timezone);
      setState({ me, permissions, org });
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

  // Role changes apply on the API at once; the menus catch up whenever the tab regains focus.
  useEffect(() => {
    const refreshPermissions = () => {
      if (document.visibilityState !== "visible") return;
      apiGet<Permissions>("/me/permissions").then(
        (permissions) => setState((s) => (s && s.org ? { ...s, permissions } : s)),
        (e) => {
          // Deactivated, or removed from the organization: back through the normal sign-in flow.
          if (e instanceof ApiError && (e.status === 401 || e.status === 403)) void load();
        },
      );
    };
    window.addEventListener("focus", refreshPermissions);
    document.addEventListener("visibilitychange", refreshPermissions);
    return () => {
      window.removeEventListener("focus", refreshPermissions);
      document.removeEventListener("visibilitychange", refreshPermissions);
    };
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
    pack: getCountryPack(state.org?.country ?? "IN"),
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
