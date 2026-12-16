"use client";

import { createContext, useContext, useEffect, useState } from "react";
import { ApiError, apiGet } from "@/lib/api";
import type { PortalMe } from "@/lib/portal";

export const MeContext = createContext<{ me: PortalMe; reload: () => Promise<void> } | null>(null);
export const usePortalMe = () => useContext(MeContext)!;

/** Send the customer back to sign-in when the portal session has ended. */
export function portalSessionEnded(e: unknown) {
  if (e instanceof ApiError && e.status === 401) {
    window.location.assign("/portal/sign-in?ended=1");
    return true;
  }
  return false;
}

/** Load a portal resource; a 401 sends the customer to sign-in. */
export function usePortalData<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) return;
    let current = true;
    setError(null);
    apiGet<T>(path)
      .then((d) => current && setData(d))
      .catch((e) => {
        if (!current || portalSessionEnded(e)) return;
        setError(
          e instanceof ApiError && e.status === 404
            ? "This document is not available."
            : e instanceof ApiError
              ? e.message
              : "Could not load this page. Try again shortly.",
        );
      });
    return () => {
      current = false;
    };
  }, [path, tick]);
  return { data, setData, error, reload: () => setTick((n) => n + 1) };
}
