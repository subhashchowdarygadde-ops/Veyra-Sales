"use client";

import { useCallback, useEffect, useState } from "react";
import { ApiError, apiEnvelope } from "./api";

/** Cursor-paginated list (API meta.has_more / next_cursor) with "load more". */
export function usePaged<T>(path: string | null) {
  const [items, setItems] = useState<T[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiError | null>(null);

  const fetchPage = useCallback(
    async (after: string | null) => {
      if (!path) return;
      setLoading(true);
      try {
        const sep = path.includes("?") ? "&" : "?";
        const env = await apiEnvelope<T[]>(
          "GET",
          after ? `${path}${sep}cursor=${encodeURIComponent(after)}` : path,
        );
        setItems((prev) => (after ? [...prev, ...env.data] : env.data));
        setHasMore(Boolean(env.meta.has_more));
        setCursor(env.meta.next_cursor ?? null);
        setError(null);
      } catch (e) {
        setError(e instanceof ApiError ? e : new ApiError(0, "network_error", "Could not reach the server"));
      } finally {
        setLoading(false);
      }
    },
    [path],
  );

  useEffect(() => {
    void fetchPage(null);
  }, [fetchPage]);

  return {
    items,
    hasMore,
    loading,
    error,
    reload: () => fetchPage(null),
    loadMore: () => fetchPage(cursor),
  };
}

/** Build a query string from defined, non-empty values. */
export function qs(params: Record<string, string | number | boolean | undefined | null>): string {
  const out = new URLSearchParams();
  for (const [k, v] of Object.entries(params))
    if (v !== undefined && v !== null && v !== "") out.set(k, String(v));
  const s = out.toString();
  return s ? `?${s}` : "";
}

/** Value that settles `ms` after the last change (search boxes). */
export function useDebounced<T>(value: T, ms = 250): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return settled;
}
