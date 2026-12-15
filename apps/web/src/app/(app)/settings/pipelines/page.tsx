"use client";

import { useState, type FormEvent } from "react";
import { apiPatch, apiPost } from "@/lib/api";
import type { Pipeline, Stage } from "@/lib/crm";
import { useResource } from "@/lib/use-resource";
import { useSubmit } from "@/lib/use-submit";
import {
  Actions,
  Alert,
  Badge,
  Button,
  Dialog,
  Field,
  Input,
  Loading,
  PageHeader,
  Row,
  Table,
} from "@/components/ui";

/** Pipeline settings: rename, add and reorder open stages, set probabilities, choose the default. */
export default function PipelinesPage() {
  const pipelines = useResource<Pipeline[]>("/pipelines");
  const { run, error, busy } = useSubmit();
  const [stageDialog, setStageDialog] = useState<{ pipeline: Pipeline; stage?: Stage } | null>(null);
  const [creating, setCreating] = useState(false);

  async function archive(stage: Stage) {
    const ok = await run(() => apiPost(`/pipeline-stages/${stage.id}/archive`));
    if (ok) await pipelines.reload();
  }
  async function makeDefault(p: Pipeline) {
    const ok = await run(() => apiPatch(`/pipelines/${p.id}`, { is_default: true }));
    if (ok) await pipelines.reload();
  }
  async function shift(p: Pipeline, stage: Stage, dir: -1 | 1) {
    const open = p.stages.filter((st) => st.kind === "open");
    const i = open.findIndex((st) => st.id === stage.id);
    const other = open[i + dir];
    if (!other) return;
    await run(async () => {
      await apiPatch(`/pipeline-stages/${stage.id}`, { position: other.position });
      await apiPatch(`/pipeline-stages/${other.id}`, { position: stage.position });
    });
    await pipelines.reload();
  }

  return (
    <>
      <PageHeader
        title="Pipelines"
        description="The stages deals move through. Every pipeline ends with one won and one lost stage."
        actions={
          <Button variant="primary" onClick={() => setCreating(true)}>
            New pipeline
          </Button>
        }
      />
      {error ? <Alert>{error}</Alert> : null}
      {pipelines.loading && !pipelines.data ? <Loading /> : null}
      {pipelines.data?.map((p) => (
        <div key={p.id} style={{ marginBottom: 28 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
            <h2>{p.name}</h2>
            {p.is_default ? (
              <Badge tone="accent">Default</Badge>
            ) : (
              <Button variant="ghost" onClick={() => void makeDefault(p)}>
                Make default
              </Button>
            )}
            <span style={{ flex: 1 }} />
            <Button onClick={() => setStageDialog({ pipeline: p })}>Add stage</Button>
          </div>
          <Table
            label={`${p.name} stages`}
            head={
              <tr>
                <th>Stage</th>
                <th>Type</th>
                <th className="num">Probability</th>
                <th />
              </tr>
            }
          >
            {p.stages.map((st, i) => (
              <tr key={st.id}>
                <td>{st.name}</td>
                <td>
                  {st.kind === "open" ? (
                    <span className="muted">Open</span>
                  ) : (
                    <Badge tone={st.kind === "won" ? "success" : "danger"}>
                      {st.kind === "won" ? "Won" : "Lost"}
                    </Badge>
                  )}
                </td>
                <td className="num">{st.probability.replace(/\.00$/, "")}%</td>
                <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                  {st.kind === "open" ? (
                    <>
                      <Button
                        variant="ghost"
                        disabled={busy || i === 0}
                        onClick={() => void shift(p, st, -1)}
                        aria-label={`Move ${st.name} up`}
                      >
                        ↑
                      </Button>
                      <Button
                        variant="ghost"
                        disabled={busy || p.stages[i + 1]?.kind !== "open"}
                        onClick={() => void shift(p, st, 1)}
                        aria-label={`Move ${st.name} down`}
                      >
                        ↓
                      </Button>
                      <Button variant="ghost" onClick={() => setStageDialog({ pipeline: p, stage: st })}>
                        Edit
                      </Button>
                      <Button variant="ghost" onClick={() => void archive(st)}>
                        Remove
                      </Button>
                    </>
                  ) : (
                    <Button variant="ghost" onClick={() => setStageDialog({ pipeline: p, stage: st })}>
                      Rename
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </Table>
        </div>
      ))}
      <StageDialog
        target={stageDialog}
        onClose={() => setStageDialog(null)}
        onSaved={() => {
          setStageDialog(null);
          void pipelines.reload();
        }}
      />
      <NewPipelineDialog
        open={creating}
        onClose={() => setCreating(false)}
        onSaved={() => {
          setCreating(false);
          void pipelines.reload();
        }}
      />
    </>
  );
}

function StageDialog({
  target,
  onClose,
  onSaved,
}: {
  target: { pipeline: Pipeline; stage?: Stage } | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const stage = target?.stage;
  const [name, setName] = useState("");
  const [probability, setProbability] = useState("");
  const [lastKey, setLastKey] = useState<string | null>(null);
  const { run, busy, error, fieldErrors } = useSubmit();
  const key = target ? `${target.pipeline.id}:${stage?.id ?? "new"}` : null;
  if (key !== lastKey) {
    setLastKey(key);
    setName(stage?.name ?? "");
    setProbability(stage ? stage.probability.replace(/\.00$/, "") : "");
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!target) return;
    const body = stage?.kind && stage.kind !== "open" ? { name } : { name, probability: Number(probability) };
    const ok = await run(() =>
      stage
        ? apiPatch(`/pipeline-stages/${stage.id}`, body)
        : apiPost(`/pipelines/${target.pipeline.id}/stages`, body),
    );
    if (ok) onSaved();
  }
  return (
    <Dialog open={target !== null} title={stage ? `Edit ${stage.name}` : "Add stage"} onClose={onClose}>
      <form onSubmit={submit} noValidate>
        {error ? <Alert>{error}</Alert> : null}
        <Field label="Name" htmlFor="stage_name" error={fieldErrors.name}>
          <Input id="stage_name" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        {!stage || stage.kind === "open" ? (
          <Field
            label="Win probability (%)"
            htmlFor="stage_prob"
            error={fieldErrors.probability}
            hint="0 to 99; used for the weighted pipeline value"
          >
            <Input
              id="stage_prob"
              inputMode="numeric"
              value={probability}
              onChange={(e) => setProbability(e.target.value)}
            />
          </Field>
        ) : null}
        <Actions>
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={busy}
            disabled={!name.trim() || ((!stage || stage.kind === "open") && probability === "")}
          >
            Save
          </Button>
        </Actions>
      </form>
    </Dialog>
  );
}

function NewPipelineDialog({
  open,
  onClose,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState("");
  const [stages, setStages] = useState("Qualification:10, Proposal:50, Negotiation:75");
  const { run, busy, error } = useSubmit();
  async function submit(e: FormEvent) {
    e.preventDefault();
    const open = stages
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean)
      .map((x) => {
        const [n, p] = x.split(":");
        return { name: (n ?? "").trim(), probability: Number(p ?? 0), kind: "open" as const };
      });
    const ok = await run(() =>
      apiPost("/pipelines", {
        name,
        stages: [
          ...open,
          { name: "Closed Won", probability: 100, kind: "won" },
          { name: "Closed Lost", probability: 0, kind: "lost" },
        ],
      }),
    );
    if (ok) onSaved();
  }
  return (
    <Dialog open={open} title="New pipeline" onClose={onClose}>
      <form onSubmit={submit} noValidate>
        {error ? <Alert>{error}</Alert> : null}
        <Field label="Name" htmlFor="pipe_name" hint="e.g. Renewals, Channel partners">
          <Input id="pipe_name" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Row>
          <Field
            label="Open stages"
            htmlFor="pipe_stages"
            hint="Name:probability, separated by commas. Won and lost stages are added for you."
          >
            <Input id="pipe_stages" value={stages} onChange={(e) => setStages(e.target.value)} />
          </Field>
        </Row>
        <Actions>
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!name.trim()}>
            Create pipeline
          </Button>
        </Actions>
      </form>
    </Dialog>
  );
}
