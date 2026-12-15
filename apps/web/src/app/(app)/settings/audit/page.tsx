"use client";

import { useCallback, useEffect, useState } from "react";
import { formatTimestamp } from "@/lib/format";
import { ApiError } from "@/lib/api";
import { Alert, Button, EmptyState, Loading, PageHeader, Table } from "@/components/ui";

interface Entry {
  id: string;
  occurred_at: string;
  actor_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  changes: Record<string, unknown> | null;
}

export default function AuditPage() {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (after: string | null) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/v1/audit-logs?limit=50${after ? `&cursor=${after}` : ""}`, {
        credentials: "same-origin",
      });
      const json = await res.json();
      if (!res.ok) throw new ApiError(res.status, json.error.code, json.error.message);
      setEntries((prev) => (after ? [...prev, ...json.data] : json.data));
      setCursor(json.meta.next_cursor);
      setHasMore(json.meta.has_more);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the audit log");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(null);
  }, [load]);

  return (
    <>
      <PageHeader
        title="Audit log"
        description="Every change made in this organization, newest first. Entries cannot be edited or deleted."
      />
      {error ? <Alert>{error}</Alert> : null}
      {!loading && !entries.length ? (
        <EmptyState title="Nothing recorded yet" body="Changes will appear here as people use VEYRA Sales." />
      ) : null}
      {entries.length ? (
        <Table
          label="Audit log"
          head={
            <tr>
              <th>When</th>
              <th>Action</th>
              <th>Record</th>
              <th>Details</th>
            </tr>
          }
        >
          {entries.map((e) => (
            <tr key={e.id}>
              <td className="muted" style={{ whiteSpace: "nowrap" }}>
                {formatTimestamp(e.occurred_at)}
              </td>
              <td style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>{e.action}</td>
              <td>{e.entity_type}</td>
              <td
                className="muted"
                style={{
                  fontSize: 12,
                  maxWidth: 420,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {e.changes ? JSON.stringify(e.changes) : ""}
              </td>
            </tr>
          ))}
        </Table>
      ) : null}
      {loading ? (
        <Loading />
      ) : hasMore ? (
        <div style={{ marginTop: 16 }}>
          <Button onClick={() => void load(cursor)}>Load more</Button>
        </div>
      ) : null}
    </>
  );
}
