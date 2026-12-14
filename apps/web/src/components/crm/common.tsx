"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ApiError, apiGet } from "@/lib/api";
import { RECORD_PATH, type Member } from "@/lib/crm";
import { useResource } from "@/lib/use-resource";
import { Alert, Button, ButtonLink, Input, Select } from "@/components/ui";
import s from "./crm.module.css";

export { s as crmStyles };

export function TagList({ tags }: { tags: string[] }) {
  if (!tags.length) return null;
  return (
    <span className={s.tags}>
      {tags.map((t) => (
        <span key={t} className={s.tag}>
          {t}
        </span>
      ))}
    </span>
  );
}

/** Members for owner/assignee selects; cached per page load. */
export function useMembers() {
  const res = useResource<Member[]>("/members");
  const active = (res.data ?? []).filter((m) => m.status === "active");
  return { members: active, nameOf: (id: string) => res.data?.find((m) => m.id === id)?.name ?? "—" };
}

export function MemberSelect({
  id,
  value,
  onChange,
  members,
  allowAll,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  members: Member[];
  allowAll?: string;
}) {
  return (
    <Select
      id={id}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      aria-label={allowAll ? "Owner" : undefined}
    >
      {allowAll !== undefined ? <option value="">{allowAll}</option> : null}
      {members.map((m) => (
        <option key={m.id} value={m.id}>
          {m.name}
        </option>
      ))}
    </Select>
  );
}

/**
 * Shows a 409 duplicate response: links to the existing records and, for soft duplicates,
 * a "create anyway" button that resends with confirm_duplicate.
 */
export function DuplicateAlert({ error, onConfirm }: { error: ApiError; onConfirm?: () => void }) {
  const dups = error.duplicates();
  const soft = dups.every((d) => d.code === "possible_duplicate");
  return (
    <Alert tone={soft ? "info" : "error"}>
      <strong>{error.message}.</strong>
      <ul style={{ margin: "6px 0", paddingLeft: 18 }}>
        {dups.map((d) => (
          <li key={d.ref!.id}>
            <Link href={`${RECORD_PATH[d.ref!.type] ?? ""}/${d.ref!.id}`} target="_blank">
              {d.ref!.label}
            </Link>{" "}
            <span className="muted">({d.message})</span>
          </li>
        ))}
      </ul>
      {soft && onConfirm ? (
        <Button type="button" onClick={onConfirm}>
          It&apos;s different, create anyway
        </Button>
      ) : null}
    </Alert>
  );
}

/** Search-as-you-type picker for companies, contacts, leads or deals. */
export function RecordPicker({
  id,
  endpoint,
  value,
  onChange,
  labelOf,
  placeholder,
  extraQuery = "",
}: {
  id: string;
  endpoint: "/companies" | "/contacts" | "/leads" | "/deals";
  value: { id: string; label: string } | null;
  onChange: (v: { id: string; label: string } | null) => void;
  labelOf: (row: Record<string, unknown>) => string;
  placeholder: string;
  extraQuery?: string;
}) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<{ id: string; label: string }[]>([]);
  const labelRef = useRef(labelOf);
  useEffect(() => {
    labelRef.current = labelOf;
  });
  useEffect(() => {
    if (value) return;
    const handle = setTimeout(() => {
      void apiGet<Record<string, unknown>[]>(
        `${endpoint}?limit=8${q ? `&q=${encodeURIComponent(q)}` : ""}${extraQuery}`,
      )
        .then((rows) => setResults(rows.map((r) => ({ id: String(r.id), label: labelRef.current(r) }))))
        .catch(() => setResults([]));
    }, 200);
    return () => clearTimeout(handle);
  }, [q, endpoint, value, extraQuery]);

  if (value)
    return (
      <div className={s.chosen}>
        <span>{value.label}</span>
        <Button type="button" variant="ghost" onClick={() => onChange(null)}>
          Change
        </Button>
      </div>
    );
  return (
    <div className={s.picker}>
      <Input
        id={id}
        value={q}
        placeholder={placeholder}
        onChange={(e) => setQ(e.target.value)}
        autoComplete="off"
      />
      {results.length ? (
        <ul className={s.results} aria-label="Matches">
          {results.map((r) => (
            <li key={r.id}>
              <button type="button" onClick={() => onChange(r)}>
                {r.label}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function LoadMore({
  hasMore,
  loading,
  onClick,
}: {
  hasMore: boolean;
  loading: boolean;
  onClick: () => void;
}) {
  if (!hasMore) return null;
  return (
    <div className={s.more}>
      <Button onClick={onClick} loading={loading}>
        Load more
      </Button>
    </div>
  );
}

/** CSV export link; the browser downloads it with the session cookie. */
export function ExportButton({ entity }: { entity: "leads" | "companies" | "contacts" | "deals" }) {
  return (
    <ButtonLink href={`/api/v1/exports/${entity}`} download>
      Export CSV
    </ButtonLink>
  );
}
