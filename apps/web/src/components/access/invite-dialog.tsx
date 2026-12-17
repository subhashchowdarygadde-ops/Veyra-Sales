"use client";

import { useState, type ChangeEvent, type DragEvent } from "react";
import { apiPost } from "@/lib/api";
import {
  PREVIEW_STATUS,
  sendable,
  type BulkResult,
  type Preview,
  type PreviewRow,
  type Role,
} from "@/lib/access";
import { useSubmit } from "@/lib/use-submit";
import { Actions, Alert, Badge, Button, Dialog, Field, Input, Select, Tabs, Textarea } from "@/components/ui";
import s from "./access.module.css";

type Mode = "single" | "paste" | "csv";
type Stage = "add" | "review" | "done";

const CSV_TEMPLATE = "Name,Email,Role\nAsha Iyer,asha@yourcompany.com,Sales Representative\n";

/**
 * Invite Users: enter people one by one, paste a list, or upload a CSV; review what the system
 * found (invalid, duplicate, already a member, already invited, shared mailboxes); pick a role per
 * person; send. Each person gets their own email and link.
 */
export function InviteDialog({
  open,
  roles,
  onClose,
  onSent,
}: {
  open: boolean;
  /** Active roles the inviter may hand out. */
  roles: Role[];
  onClose: () => void;
  onSent: () => void;
}) {
  const [mode, setMode] = useState<Mode>("single");
  const [stage, setStage] = useState<Stage>("add");
  const [defaultRole, setDefaultRole] = useState("");
  const [entries, setEntries] = useState([{ email: "", name: "", role_id: "" }]);
  const [text, setText] = useState("");
  const [csv, setCsv] = useState<{ name: string; text: string } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [rows, setRows] = useState<PreviewRow[]>([]);
  const [resendExisting, setResendExisting] = useState(false);
  const [message, setMessage] = useState("");
  const [result, setResult] = useState<BulkResult | null>(null);
  const { busy, error, run } = useSubmit();

  function reset() {
    setStage("add");
    setEntries([{ email: "", name: "", role_id: "" }]);
    setText("");
    setCsv(null);
    setRows([]);
    setResult(null);
    setMessage("");
    setResendExisting(false);
  }
  function close() {
    reset();
    onClose();
  }

  async function readFile(file: File | undefined) {
    if (!file) return;
    if (file.size > 1_000_000) {
      setCsv({ name: file.name, text: "" });
      return;
    }
    setCsv({ name: file.name, text: await file.text() });
  }

  async function review() {
    const body =
      mode === "single"
        ? {
            entries: entries
              .filter((e) => e.email.trim())
              .map((e) => ({ email: e.email, name: e.name || null, role_id: e.role_id || null })),
            default_role_id: defaultRole || null,
          }
        : mode === "paste"
          ? { text, default_role_id: defaultRole || null }
          : { csv: csv?.text ?? "", default_role_id: defaultRole || null };
    const preview = await run(() => apiPost<Preview>("/invitations/preview", body));
    if (preview) {
      setRows(preview.rows);
      setStage("review");
    }
  }

  const willSend = rows.filter(
    (r) => sendable(r) || (resendExisting && r.status === "already_invited" && r.role_id),
  );
  const needsRole = rows.filter(
    (r) => (r.status === "ready" || r.status === "expired_invitation") && !r.role_id,
  ).length;
  const shared = rows.filter((r) => r.warnings.includes("shared_mailbox") && r.status !== "duplicate");

  async function send() {
    const res = await run(() =>
      apiPost<BulkResult>("/invitations/bulk", {
        invitations: willSend.map((r) => ({ email: r.email, name: r.name, role_id: r.role_id })),
        personal_message: message.trim() || null,
        resend_existing: resendExisting,
      }),
    );
    if (res) {
      setResult(res);
      setStage("done");
      onSent();
    }
  }

  const canReview =
    mode === "single"
      ? entries.some((e) => e.email.trim()) &&
        entries.every((e) => !e.email.trim() || e.role_id || defaultRole)
      : mode === "paste"
        ? text.trim().length > 0
        : Boolean(csv?.text);

  return (
    <Dialog
      open={open}
      title="Invite users"
      onClose={close}
      wide
      className={stage === "review" ? s.reviewWide : undefined}
    >
      {error ? <Alert>{error}</Alert> : null}

      {stage === "add" ? (
        <>
          <p className="muted" style={{ marginTop: 0 }}>
            Everyone gets their own invitation email and creates their own password. Invite people at their
            own work address, not a shared one like sales-team@.
          </p>
          <div className={s.modeTabs}>
            <Tabs
              label="How to add people"
              value={mode}
              onChange={setMode}
              options={[
                { value: "single", label: "Enter emails" },
                { value: "paste", label: "Paste a list" },
                { value: "csv", label: "Upload CSV" },
              ]}
            />
          </div>
          <Field
            label={mode === "single" ? "Default role" : "Role"}
            htmlFor="invite_default_role"
            hint={
              mode === "csv"
                ? "Used for rows without a Role column. You can change each person's role on the next screen."
                : "You can change each person's role on the next screen."
            }
          >
            <Select
              id="invite_default_role"
              value={defaultRole}
              onChange={(e) => setDefaultRole(e.target.value)}
            >
              <option value="">Choose a role</option>
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </Select>
          </Field>

          {mode === "single" ? (
            <div>
              {entries.map((e, i) => (
                <div key={i} className={s.entryRow}>
                  <Input
                    type="email"
                    aria-label={`Email ${i + 1}`}
                    placeholder="name@company.com"
                    value={e.email}
                    onChange={(ev) =>
                      setEntries(entries.map((x, j) => (j === i ? { ...x, email: ev.target.value } : x)))
                    }
                  />
                  <Input
                    aria-label={`Name ${i + 1}`}
                    placeholder="Full name (optional)"
                    value={e.name}
                    onChange={(ev) =>
                      setEntries(entries.map((x, j) => (j === i ? { ...x, name: ev.target.value } : x)))
                    }
                  />
                  <Select
                    aria-label={`Role ${i + 1}`}
                    value={e.role_id}
                    onChange={(ev) =>
                      setEntries(entries.map((x, j) => (j === i ? { ...x, role_id: ev.target.value } : x)))
                    }
                  >
                    <option value="">{defaultRole ? "Default role" : "Choose a role"}</option>
                    {roles.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </Select>
                  <Button
                    type="button"
                    variant="ghost"
                    aria-label={`Remove person ${i + 1}`}
                    disabled={entries.length === 1}
                    onClick={() => setEntries(entries.filter((_, j) => j !== i))}
                  >
                    Remove
                  </Button>
                </div>
              ))}
              <Button
                type="button"
                variant="ghost"
                onClick={() => setEntries([...entries, { email: "", name: "", role_id: "" }])}
              >
                + Add another person
              </Button>
            </div>
          ) : null}

          {mode === "paste" ? (
            <Field
              label="Email addresses"
              htmlFor="invite_paste"
              hint="Separate with commas, spaces or new lines. “Full Name <name@company.com>” works too."
            >
              <Textarea
                id="invite_paste"
                rows={7}
                value={text}
                placeholder={"asha@company.com, ravi@company.com\nMeera Shah <meera@company.com>"}
                onChange={(e) => setText(e.target.value)}
              />
            </Field>
          ) : null}

          {mode === "csv" ? (
            <div
              className={[s.dropzone, dragging && s.dropzoneActive].filter(Boolean).join(" ")}
              onDragOver={(e: DragEvent) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e: DragEvent) => {
                e.preventDefault();
                setDragging(false);
                void readFile(e.dataTransfer.files[0]);
              }}
            >
              <strong>{csv ? csv.name : "Drop a CSV file here"}</strong>
              {csv && !csv.text ? <span>That file is empty or larger than 1 MB.</span> : null}
              <span>
                Columns: Name, Email and, optionally, Role (matching a role name). Up to 500 people.
              </span>
              <label className={s.linkButton} style={{ cursor: "pointer" }}>
                <input
                  type="file"
                  accept=".csv,text/csv"
                  aria-label="CSV file"
                  style={{ position: "absolute", width: 1, height: 1, opacity: 0 }}
                  onChange={(e: ChangeEvent<HTMLInputElement>) => void readFile(e.target.files?.[0])}
                />
                Choose a file
              </label>
              <a
                href={`data:text/csv;charset=utf-8,${encodeURIComponent(CSV_TEMPLATE)}`}
                download="invite-users.csv"
              >
                Download a template
              </a>
            </div>
          ) : null}

          <Actions>
            <Button type="button" onClick={close}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              loading={busy}
              disabled={!canReview}
              onClick={() => void review()}
            >
              Review
            </Button>
          </Actions>
        </>
      ) : null}

      {stage === "review" ? (
        <>
          <div className={s.summaryBar} aria-label="Summary">
            <Badge tone="success">{willSend.length} to invite</Badge>
            {(
              ["invalid", "duplicate", "already_member", "deactivated_member", "already_invited"] as const
            ).map((st) => {
              const n = rows.filter((r) => r.status === st).length;
              return n ? (
                <Badge key={st} tone={PREVIEW_STATUS[st].tone}>
                  {n} {PREVIEW_STATUS[st].label.toLowerCase()}
                </Badge>
              ) : null;
            })}
          </div>
          {shared.length ? (
            <Alert tone="info">
              {shared.map((r) => r.email).join(", ")} {shared.length === 1 ? "looks" : "look"} like a shared
              or group mailbox. Each employee should have their own login: invite them at their personal work
              address instead, and remove shared addresses here.
            </Alert>
          ) : null}
          {needsRole ? (
            <Alert>Choose a role for {needsRole === 1 ? "1 person" : `${needsRole} people`}.</Alert>
          ) : null}
          <div className={s.reviewTable}>
            <table aria-label="People to invite">
              <thead>
                <tr>
                  <th>Email</th>
                  <th>Name</th>
                  <th>Role</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => {
                  const active =
                    r.status === "ready" ||
                    r.status === "expired_invitation" ||
                    (resendExisting && r.status === "already_invited");
                  return (
                    <tr key={`${r.row}-${i}`} className={active ? undefined : s.rowSkipped}>
                      <td>{r.email || <span className="muted">(empty)</span>}</td>
                      <td>{r.name ?? ""}</td>
                      <td>
                        {active ? (
                          <Select
                            aria-label={`Role for ${r.email}`}
                            value={r.role_id ?? ""}
                            invalid={!r.role_id}
                            onChange={(e) => {
                              const role = roles.find((x) => x.id === e.target.value);
                              setRows(
                                rows.map((x, j) =>
                                  j === i
                                    ? {
                                        ...x,
                                        role_id: role?.id ?? null,
                                        role_name: role?.name ?? null,
                                        role_issue: null,
                                      }
                                    : x,
                                ),
                              );
                            }}
                          >
                            <option value="">Choose a role</option>
                            {roles.map((x) => (
                              <option key={x.id} value={x.id}>
                                {x.name}
                              </option>
                            ))}
                          </Select>
                        ) : (
                          (r.role_name ?? "")
                        )}
                        {r.role_issue && active ? <div className={s.small}>{r.role_issue}</div> : null}
                      </td>
                      <td>
                        <Badge tone={PREVIEW_STATUS[r.status].tone}>{PREVIEW_STATUS[r.status].label}</Badge>
                        {r.warnings.includes("shared_mailbox") ? (
                          <>
                            {" "}
                            <Badge tone="warning">Shared mailbox?</Badge>
                          </>
                        ) : null}
                        {r.message ? <div className={s.small}>{r.message}</div> : null}
                      </td>
                      <td>
                        <Button
                          type="button"
                          variant="ghost"
                          aria-label={`Remove ${r.email}`}
                          onClick={() => setRows(rows.filter((_, j) => j !== i))}
                        >
                          Remove
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {rows.some((r) => r.status === "already_invited") ? (
            <label style={{ display: "flex", gap: 8, margin: "12px 0", fontSize: 13 }}>
              <input
                type="checkbox"
                checked={resendExisting}
                onChange={(e) => setResendExisting(e.target.checked)}
              />
              Also send a new link to people who were already invited (their old link stops working)
            </label>
          ) : null}
          <Field
            label="Personal message"
            htmlFor="invite_message"
            hint="Optional. Added to every invitation email."
          >
            <Textarea
              id="invite_message"
              maxLength={1000}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
            />
          </Field>
          <Actions>
            <Button type="button" onClick={() => setStage("add")}>
              Back
            </Button>
            <Button
              type="button"
              variant="primary"
              loading={busy}
              disabled={!willSend.length || needsRole > 0}
              onClick={() => void send()}
            >
              {willSend.length === 1 ? "Send 1 invitation" : `Send ${willSend.length} invitations`}
            </Button>
          </Actions>
        </>
      ) : null}

      {stage === "done" && result ? (
        <>
          <Alert tone="success">
            {result.sent === 1 ? "1 invitation sent." : `${result.sent} invitations sent.`} Each person gets
            their own email with a personal link that works once.
          </Alert>
          {result.skipped ? (
            <p className="muted">
              {result.skipped} skipped:{" "}
              {result.results
                .filter((r) => r.status === "skipped")
                .map((r) => `${r.email} (${(r.reason ?? "").replace(/_/g, " ")})`)
                .join(", ")}
            </p>
          ) : null}
          {result.results.some((r) => r.accept_url) ? (
            <>
              <Alert tone="info">
                Email delivery is turned off on this server (development mode), so here are the invitation
                links. In production they are only sent by email.
              </Alert>
              <div className={s.reviewTable}>
                <table aria-label="Invitation links">
                  <tbody>
                    {result.results
                      .filter((r) => r.accept_url)
                      .map((r) => (
                        <tr key={r.email}>
                          <td>{r.email}</td>
                          <td>
                            <Input
                              readOnly
                              aria-label={`Invitation link for ${r.email}`}
                              value={r.accept_url}
                              onFocus={(e) => e.currentTarget.select()}
                            />
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : null}
          <Actions>
            <Button type="button" onClick={reset}>
              Invite more people
            </Button>
            <Button type="button" variant="primary" onClick={close}>
              Done
            </Button>
          </Actions>
        </>
      ) : null}
    </Dialog>
  );
}
