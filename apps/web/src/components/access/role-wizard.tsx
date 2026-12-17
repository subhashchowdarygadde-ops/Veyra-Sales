"use client";

import { useMemo, useState } from "react";
import { ApiError } from "@/lib/api";
import {
  countActions,
  grantsToSelection,
  moduleScope,
  newlySensitive,
  SCOPE_SHORT,
  selectionToGrants,
  setModuleScope,
  summarize,
  toggleAction,
  widenedScopes,
  type Catalogue,
  type CatalogueModule,
  type Grant,
  type Role,
  type Scope,
  type Selection,
} from "@/lib/access";
import { Alert, Badge, Button, Field, Input, Select, Textarea } from "@/components/ui";
import s from "./access.module.css";

const STEPS = ["Name and description", "Modules", "Actions", "Record access", "Review and save"] as const;

export interface RoleDraft {
  name: string;
  description: string;
  grants: Grant[];
  template_key: string | null;
}

/**
 * Guided role editor. Create mode walks the five steps in order; edit mode lets the administrator
 * jump to any step. Permission codes never appear: everything comes from the catalogue's wording.
 */
export function RoleWizard({
  catalogue,
  role,
  roles,
  onSave,
  onCancel,
}: {
  catalogue: Catalogue;
  /** The role being edited; absent when creating. */
  role?: Role;
  /** Existing roles, for the "name already used" check. */
  roles: Role[];
  onSave: (draft: RoleDraft) => Promise<void>;
  onCancel: () => void;
}) {
  const editing = Boolean(role);
  const [step, setStep] = useState(0);
  const [reached, setReached] = useState(editing ? STEPS.length - 1 : 0);
  const [name, setName] = useState(role?.name ?? "");
  const [description, setDescription] = useState(role?.description ?? "");
  const [template, setTemplate] = useState<string | null>(role ? role.template_key : null);
  const initial = useMemo(() => grantsToSelection(catalogue, role?.grants ?? []), [catalogue, role]);
  const [sel, setSel] = useState<Selection>(initial);
  const [defaultScope, setDefaultScope] = useState<Scope>("own");
  const [search, setSearch] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmed, setConfirmed] = useState(false);

  const trimmed = name.trim();
  const nameTaken = roles.some((r) => r.id !== role?.id && r.name.toLowerCase() === trimmed.toLowerCase());
  const chosen = catalogue.modules.filter((m) => sel[m.key]);
  const q = search.trim().toLowerCase();
  const matches = (m: CatalogueModule) =>
    !q ||
    m.label.toLowerCase().includes(q) ||
    m.description.toLowerCase().includes(q) ||
    m.actions.some((a) => a.label.toLowerCase().includes(q) || a.description.toLowerCase().includes(q));

  const sensitive = newlySensitive(catalogue, initial, sel);
  const widened = widenedScopes(catalogue, initial, sel);
  const affected = role?.member_count ?? 0;
  const needsConfirm = (sensitive.length > 0 || widened.length > 0) && !confirmed;

  function canLeave(i: number): string | null {
    if (i === 0) {
      if (!trimmed) return "Give the role a name.";
      if (nameTaken) return "Another role already has this name.";
    }
    if (i === 1 && !chosen.length) return "Choose at least one module this role can use.";
    return null;
  }
  function go(to: number) {
    for (let i = step; i < to; i++) {
      const problem = canLeave(i);
      if (problem) {
        setError(problem);
        setStep(i);
        return;
      }
    }
    setError(null);
    setStep(to);
    setReached((r) => Math.max(r, to));
  }

  function applyTemplate(key: string | null) {
    setTemplate(key);
    const t = catalogue.templates.find((x) => x.key === key);
    setSel(t ? grantsToSelection(catalogue, t.grants) : {});
    if (t && !trimmed) setName(t.name);
    if (t && !description.trim()) setDescription(t.description);
  }

  function setModule(m: CatalogueModule, on: boolean) {
    if (!on) {
      const next = { ...sel };
      delete next[m.key];
      setSel(next);
      return;
    }
    const first = m.actions.find((a) => a.kind === "view") ?? m.actions[0]!;
    setSel(toggleAction(m, sel, first.key, true, defaultScope));
  }
  function setAllModules(on: boolean) {
    if (!on) return setSel({});
    let next = sel;
    for (const m of catalogue.modules.filter(matches))
      if (!next[m.key]) {
        const first = m.actions.find((a) => a.kind === "view") ?? m.actions[0]!;
        next = toggleAction(m, next, first.key, true, defaultScope);
      }
    setSel(next);
  }
  function setAllActions(m: CatalogueModule, on: boolean) {
    let next = sel;
    for (const a of m.actions) next = toggleAction(m, next, a.key, on, defaultScope);
    if (!on) {
      // Keep the module with its view action so "Deselect all" doesn't silently drop the module.
      const first = m.actions.find((a) => a.kind === "view") ?? m.actions[0]!;
      next = toggleAction(m, next, first.key, true, defaultScope);
    }
    setSel(next);
  }

  async function save() {
    if (needsConfirm) return;
    setBusy(true);
    setError(null);
    try {
      await onSave({
        name: trimmed,
        description: description.trim(),
        grants: selectionToGrants(catalogue, sel),
        template_key: template,
      });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not save the role. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const groups = ["Sales", "Billing", "Insights", "Administration"] as const;

  return (
    <div>
      <ol className={s.stepper} aria-label="Steps">
        {STEPS.map((label, i) => (
          <li key={label} className={s.step}>
            <button
              type="button"
              className={[s.stepButton, i === step && s.stepCurrent, i < step && s.stepDone]
                .filter(Boolean)
                .join(" ")}
              aria-current={i === step ? "step" : undefined}
              disabled={i > reached}
              onClick={() => go(i)}
            >
              <span className={s.stepNumber}>{i + 1}</span>
              {label}
            </button>
          </li>
        ))}
      </ol>

      <div className={s.wizardBody}>
        {error ? <Alert>{error}</Alert> : null}

        {step === 0 ? (
          <>
            <h2>Name the role</h2>
            <p className={s.lead}>Use a name your team will recognise, like “Regional Sales Manager”.</p>
            <Field
              label="Role name"
              htmlFor="role_name"
              error={nameTaken ? "Another role already has this name" : undefined}
            >
              <Input
                id="role_name"
                value={name}
                maxLength={100}
                invalid={nameTaken}
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
            <Field
              label="Description"
              htmlFor="role_description"
              hint="Optional. Who this role is for and what they do."
            >
              <Textarea
                id="role_description"
                value={description}
                maxLength={500}
                onChange={(e) => setDescription(e.target.value)}
              />
            </Field>
            {!editing ? (
              <>
                <h3 className={s.groupTitle}>Start from</h3>
                <div className={s.cardGrid} role="radiogroup" aria-label="Start from">
                  <label className={[s.choice, template === null && s.choiceOn].filter(Boolean).join(" ")}>
                    <input
                      type="radio"
                      name="template"
                      checked={template === null}
                      onChange={() => applyTemplate(null)}
                    />
                    <span>
                      <span className={s.choiceTitle}>A blank role</span>
                      <span className={s.choiceText}>Choose every module and action yourself.</span>
                    </span>
                  </label>
                  {catalogue.templates.map((t) => (
                    <label
                      key={t.key}
                      className={[s.choice, template === t.key && s.choiceOn].filter(Boolean).join(" ")}
                    >
                      <input
                        type="radio"
                        name="template"
                        checked={template === t.key}
                        onChange={() => applyTemplate(t.key)}
                      />
                      <span>
                        <span className={s.choiceTitle}>{t.name}</span>
                        <span className={s.choiceText}>{t.description}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </>
            ) : null}
          </>
        ) : null}

        {step === 1 ? (
          <>
            <h2>Which parts of VEYRA Sales can this role use?</h2>
            <p className={s.lead}>
              Pick the modules. You choose exactly what they can do in each one in the next step.
            </p>
            <div className={s.toolbar}>
              <Input
                type="search"
                placeholder="Search modules"
                aria-label="Search modules"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <span className={s.spacer} />
              <Button type="button" variant="ghost" onClick={() => setAllModules(true)}>
                Select all
              </Button>
              <Button type="button" variant="ghost" onClick={() => setAllModules(false)}>
                Deselect all
              </Button>
            </div>
            {groups.map((g) => {
              const mods = catalogue.modules.filter((m) => m.group === g && matches(m));
              if (!mods.length) return null;
              return (
                <div key={g}>
                  <h3 className={s.groupTitle}>{g}</h3>
                  <div className={s.cardGrid}>
                    {mods.map((m) => (
                      <label
                        key={m.key}
                        className={[s.choice, sel[m.key] && s.choiceOn].filter(Boolean).join(" ")}
                      >
                        <input
                          type="checkbox"
                          checked={Boolean(sel[m.key])}
                          onChange={(e) => setModule(m, e.target.checked)}
                        />
                        <span>
                          <span className={s.choiceTitle}>{m.label}</span>
                          <span className={s.choiceText}>{m.description}</span>
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              );
            })}
          </>
        ) : null}

        {step === 2 ? (
          <>
            <h2>What can they do in each module?</h2>
            <p className={s.lead}>
              Tick the actions this role needs. Some actions need others (editing needs viewing); those are
              ticked for you.
            </p>
            <div className={s.toolbar}>
              <Input
                type="search"
                placeholder="Search actions"
                aria-label="Search actions"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            {chosen.filter(matches).map((m) => {
              const on = m.actions.filter((a) => sel[m.key]?.[a.key]).length;
              return (
                <section key={m.key} className={s.modulePanel} aria-label={m.label}>
                  <div className={s.moduleHead}>
                    <div>
                      <h3>{m.label}</h3>
                      <p>
                        {on} of {m.actions.length} actions
                      </p>
                    </div>
                    <span className={s.spacer} />
                    {m.actions.length > 1 ? (
                      on === m.actions.length ? (
                        <button
                          type="button"
                          className={s.linkButton}
                          onClick={() => setAllActions(m, false)}
                        >
                          Deselect all
                        </button>
                      ) : (
                        <button type="button" className={s.linkButton} onClick={() => setAllActions(m, true)}>
                          Select all
                        </button>
                      )
                    ) : null}
                  </div>
                  <ul className={s.actionList}>
                    {m.actions
                      .filter((a) => !q || matches({ ...m, actions: [a] }))
                      .map((a) => {
                        const id = `act-${m.key}-${a.key}`;
                        return (
                          <li key={a.key} className={s.actionItem}>
                            <input
                              id={id}
                              type="checkbox"
                              checked={Boolean(sel[m.key]?.[a.key])}
                              onChange={(e) =>
                                setSel(toggleAction(m, sel, a.key, e.target.checked, defaultScope))
                              }
                            />
                            <label htmlFor={id}>
                              <span className={s.actionLabel}>{a.label}</span>
                              {a.sensitive ? <span className={s.tag}>Sensitive</span> : null}
                              <span className={s.actionHelp}>{a.description}</span>
                            </label>
                          </li>
                        );
                      })}
                  </ul>
                </section>
              );
            })}
          </>
        ) : null}

        {step === 3 ? (
          <RecordAccess
            catalogue={catalogue}
            modules={chosen}
            sel={sel}
            setSel={setSel}
            defaultScope={defaultScope}
            setDefaultScope={setDefaultScope}
          />
        ) : null}

        {step === 4 ? (
          <>
            <h2>Review and save</h2>
            <p className={s.lead}>
              <strong>{trimmed}</strong>
              {description.trim() ? ` — ${description.trim()}` : null}
            </p>
            <RoleSummary catalogue={catalogue} grants={selectionToGrants(catalogue, sel)} />
            {sensitive.length || widened.length ? (
              <div className={s.warnBox} role="alert">
                <h3>Check these before saving</h3>
                {editing && affected ? (
                  <p>
                    This changes access for <strong>{affected}</strong> {affected === 1 ? "person" : "people"}{" "}
                    straight away.
                  </p>
                ) : null}
                <ul>
                  {sensitive.map((x) => (
                    <li key={`${x.module}-${x.action}`}>
                      New sensitive access: {x.module}: {x.action}
                    </li>
                  ))}
                  {widened.map((x) => (
                    <li key={`w-${x.module}-${x.action}`}>
                      Wider record access: {x.module}: {x.action} now covers {SCOPE_SHORT[x.to].toLowerCase()}
                    </li>
                  ))}
                </ul>
                <label style={{ display: "flex", gap: 8, marginTop: 8 }}>
                  <input
                    type="checkbox"
                    checked={confirmed}
                    onChange={(e) => setConfirmed(e.target.checked)}
                  />
                  I understand and want to give this access
                </label>
              </div>
            ) : editing && affected ? (
              <Alert tone="info">
                {affected} {affected === 1 ? "person has" : "people have"} this role. Changes apply to them
                immediately.
              </Alert>
            ) : null}
          </>
        ) : null}

        <div className={s.footer}>
          <Button type="button" variant="ghost" onClick={step === 0 ? onCancel : () => go(step - 1)}>
            {step === 0 ? "Cancel" : "Back"}
          </Button>
          <span className="muted" style={{ fontSize: 13 }}>
            {chosen.length} modules · {countActions(sel)} actions
          </span>
          {step < STEPS.length - 1 ? (
            <Button type="button" variant="primary" onClick={() => go(step + 1)}>
              Continue
            </Button>
          ) : (
            <Button
              type="button"
              variant="primary"
              loading={busy}
              disabled={needsConfirm}
              onClick={() => void save()}
            >
              {editing ? "Save changes" : "Create role"}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

function RecordAccess({
  catalogue,
  modules,
  sel,
  setSel,
  defaultScope,
  setDefaultScope,
}: {
  catalogue: Catalogue;
  modules: CatalogueModule[];
  sel: Selection;
  setSel: (s: Selection) => void;
  defaultScope: Scope;
  setDefaultScope: (s: Scope) => void;
}) {
  const [detail, setDetail] = useState<Record<string, boolean>>({});
  const scopedModules = modules.filter((m) => m.actions.some((a) => a.scoped && sel[m.key]?.[a.key]));
  return (
    <>
      <h2>Which records can they see and work on?</h2>
      <p className={s.lead}>
        For record-based modules, choose whose records this role reaches. Settings and other modules without
        records are not affected.
      </p>
      {scopedModules.length ? (
        <div className={s.toolbar}>
          <span style={{ fontSize: 13 }}>Set every module to</span>
          {catalogue.scopes.map((sc) => (
            <Button
              key={sc.key}
              type="button"
              variant={defaultScope === sc.key ? "primary" : "secondary"}
              onClick={() => {
                setDefaultScope(sc.key);
                let next = sel;
                for (const m of scopedModules) next = setModuleScope(m, next, sc.key);
                setSel(next);
              }}
            >
              {sc.label}
            </Button>
          ))}
        </div>
      ) : (
        <Alert tone="info">
          None of the chosen actions work with individual records, so there is nothing to set here.
        </Alert>
      )}
      {scopedModules.map((m) => {
        const current = moduleScope(m, sel);
        const open = detail[m.key] || current === "mixed";
        return (
          <section key={m.key} className={s.modulePanel} aria-label={`${m.label} record access`}>
            <div className={s.moduleHead}>
              <h3>{m.label}</h3>
              <span className={s.spacer} />
              {current === "mixed" ? <Badge tone="info">Different per action</Badge> : null}
              {current !== "mixed" ? (
                <button
                  type="button"
                  className={s.linkButton}
                  onClick={() => setDetail({ ...detail, [m.key]: !open })}
                >
                  {open ? "Hide per-action settings" : "Set per action"}
                </button>
              ) : null}
            </div>
            <div className={s.scopeRow} role="radiogroup" aria-label={`${m.label}: records`}>
              {catalogue.scopes.map((sc) => (
                <label
                  key={sc.key}
                  className={[s.choice, current === sc.key && s.choiceOn].filter(Boolean).join(" ")}
                >
                  <input
                    type="radio"
                    name={`scope-${m.key}`}
                    checked={current === sc.key}
                    onChange={() => setSel(setModuleScope(m, sel, sc.key))}
                  />
                  <span>
                    <span className={s.choiceTitle}>{sc.label}</span>
                    <span className={s.choiceText}>{sc.description}</span>
                  </span>
                </label>
              ))}
            </div>
            {open ? (
              <div className={s.scopeDetail}>
                <table>
                  <tbody>
                    {m.actions
                      .filter((a) => a.scoped && sel[m.key]?.[a.key])
                      .map((a) => (
                        <tr key={a.key}>
                          <td>{a.label}</td>
                          <td style={{ textAlign: "right" }}>
                            <Select
                              aria-label={`${a.label}: records`}
                              value={sel[m.key]![a.key] as Scope}
                              onChange={(e) =>
                                setSel({
                                  ...sel,
                                  [m.key]: { ...sel[m.key], [a.key]: e.target.value as Scope },
                                })
                              }
                            >
                              {catalogue.scopes.map((sc) => (
                                <option key={sc.key} value={sc.key}>
                                  {sc.label}
                                </option>
                              ))}
                            </Select>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </section>
        );
      })}
    </>
  );
}

/** Module-by-module summary of what a role allows, in plain words. */
export function RoleSummary({ catalogue, grants }: { catalogue: Catalogue; grants: Grant[] }) {
  const lines = summarize(catalogue, grants);
  if (!lines.length) return <p className="muted">This role has no access yet.</p>;
  return (
    <ul className={s.summaryList} aria-label="Permission summary">
      {lines.map((l) => (
        <li key={l.module.key} className={s.summaryItem}>
          <strong>{l.module.label}</strong>
          <span>
            {l.full && l.actions.length > 1 ? "Everything: " : ""}
            {l.actions.map((a) => a.label).join(", ")}
          </span>
          <span className="muted">
            {l.scope === "mixed" ? "Mixed record access" : l.scope ? SCOPE_SHORT[l.scope] : ""}
          </span>
        </li>
      ))}
    </ul>
  );
}
