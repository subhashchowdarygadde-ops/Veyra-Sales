"use client";

import { useState } from "react";
import { apiPatch, apiPost } from "@/lib/api";
import type { AutomationRule } from "@/lib/notifications";
import { useSession } from "@/lib/session";
import { useResource } from "@/lib/use-resource";
import { useSubmit } from "@/lib/use-submit";
import { Alert, Badge, Button, Input, Loading, PageHeader, Table } from "@/components/ui";

/**
 * Built-in automation rules (ADR-0012): who is told about what, whether an email copy is sent,
 * and the number of days where a rule has one. Owners and administrators change them.
 */
export default function AutomationPage() {
  const { can } = useSession();
  const manage = can("org:manage");
  const rules = useResource<AutomationRule[]>("/automation/rules");
  const { run, busy, error } = useSubmit();
  const [notice, setNotice] = useState<string | null>(null);
  const [days, setDays] = useState<Record<string, string>>({});

  // Changes show at once; a refused change is put back.
  const [pending, setPending] = useState<Record<string, Partial<AutomationRule>>>({});
  const update = (key: string, patch: Partial<Pick<AutomationRule, "enabled" | "email" | "days">>) => {
    setPending((p) => ({ ...p, [key]: { ...p[key], ...patch } }));
    void run(() => apiPatch(`/automation/rules/${key}`, patch)).then(async (r) => {
      if (r) {
        setNotice("Saved.");
        await rules.reload();
      }
      setPending((p) => {
        const { [key]: _done, ...rest } = p;
        return rest;
      });
    });
  };
  const shown = (rules.data ?? []).map((r) => ({ ...r, ...pending[r.key] }));

  return (
    <>
      <PageHeader
        title="Automation"
        description="Rules that remind your team and tell them what changed. Notifications appear under Notifications; email copies go to the person's sign-in address."
        actions={
          manage ? (
            <Button
              loading={busy}
              onClick={() =>
                void run(() => apiPost<{ notifications: number }>("/automation/run")).then(
                  (r) => r && setNotice(`Rules checked now: ${r.notifications} new notification(s).`),
                )
              }
            >
              Check rules now
            </Button>
          ) : null
        }
      />
      {error ? <Alert>{error}</Alert> : null}
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      {!manage ? <Alert tone="info">Only owners and administrators can change these rules.</Alert> : null}
      {rules.error ? <Alert>{rules.error.message}</Alert> : null}
      {!rules.data ? (
        <Loading />
      ) : (
        <Table
          label="Automation rules"
          head={
            <tr>
              <th>Rule</th>
              <th>Who is told</th>
              <th>On</th>
              <th>Email copy</th>
              <th>Days</th>
            </tr>
          }
        >
          {shown.map((r) => (
            <tr key={r.key} data-testid={`rule-${r.key}`}>
              <td>
                <strong>{r.title}</strong>{" "}
                <Badge tone={r.kind === "event" ? "info" : "neutral"}>
                  {r.kind === "event" ? "On change" : "Checked regularly"}
                </Badge>
                <div className="muted" style={{ fontSize: 13 }}>
                  {r.description}
                </div>
              </td>
              <td style={{ fontSize: 13 }}>{r.recipients}</td>
              <td>
                <input
                  type="checkbox"
                  aria-label={`${r.title} on`}
                  checked={r.enabled}
                  disabled={!manage}
                  onChange={(e) => update(r.key, { enabled: e.target.checked })}
                />
              </td>
              <td>
                <input
                  type="checkbox"
                  aria-label={`${r.title} email copy`}
                  checked={r.email}
                  disabled={!manage}
                  onChange={(e) => update(r.key, { email: e.target.checked })}
                />
              </td>
              <td>
                {r.days_label ? (
                  <form
                    style={{ display: "flex", gap: 6, alignItems: "center" }}
                    onSubmit={(e) => {
                      e.preventDefault();
                      const v = Number(days[r.key] ?? r.days);
                      if (Number.isInteger(v)) update(r.key, { days: v });
                    }}
                  >
                    <Input
                      type="number"
                      min={1}
                      max={365}
                      style={{ width: 80 }}
                      aria-label={`${r.title}: ${r.days_label}`}
                      value={days[r.key] ?? String(r.days)}
                      disabled={!manage}
                      onChange={(e) => setDays({ ...days, [r.key]: e.target.value })}
                    />
                    {manage && days[r.key] !== undefined && days[r.key] !== String(r.days) ? (
                      <Button type="submit" loading={busy}>
                        Save
                      </Button>
                    ) : null}
                  </form>
                ) : (
                  <span className="muted">—</span>
                )}
              </td>
            </tr>
          ))}
        </Table>
      )}
    </>
  );
}
