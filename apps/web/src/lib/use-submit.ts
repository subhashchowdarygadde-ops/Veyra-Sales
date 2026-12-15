"use client";

import { useState } from "react";
import { ApiError } from "./api";

/** Form submission state: busy flag, top-level error and per-field errors from the API. */
export function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [apiError, setApiError] = useState<ApiError | null>(null);

  async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(true);
    setError(null);
    setFieldErrors({});
    setApiError(null);
    try {
      return await fn();
    } catch (e) {
      if (e instanceof ApiError) {
        setApiError(e);
        if (e.duplicates().length) return undefined; // shown by DuplicateAlert
        const fields = e.fieldErrors();
        setFieldErrors(fields);
        if (!Object.keys(fields).length || e.status !== 422) setError(e.message);
      } else {
        setError("Could not reach the server. Check your connection and try again.");
      }
      return undefined;
    } finally {
      setBusy(false);
    }
  }
  /** apiError: the last API error (e.g. a duplicate warning with links to existing records). */
  const duplicate = apiError?.duplicates().length ? apiError : null;
  return { busy, error, fieldErrors, run, apiError, duplicate };
}
