"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { ApiError, apiPost } from "@/lib/api";
import { DEAL_STATUS, type Deal, type Pipeline, type Stage } from "@/lib/crm";
import { formatDate, formatMoney, formatMoneyList } from "@/lib/format";
import { useSession } from "@/lib/session";
import { qs, useDebounced, usePaged } from "@/lib/use-paged";
import { useResource } from "@/lib/use-resource";
import {
  Actions,
  Alert,
  Badge,
  Button,
  Dialog,
  EmptyState,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  Tabs,
  Textarea,
} from "@/components/ui";
import { ExportButton, LoadMore, MemberSelect, crmStyles as s, useMembers } from "@/components/crm/common";
import { DealDialog } from "@/components/crm/forms";

interface BoardStage extends Stage {
  deal_count: number;
  /** Per currency; amounts in different currencies are never added. */
  totals: { currency: string; value: string; weighted_value: string }[];
  deals: Deal[];
}
interface Board {
  pipeline: { id: string; name: string };
  stages: BoardStage[];
}

export default function DealsPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Deals />
    </Suspense>
  );
}

function Deals() {
  const { can } = useSession();
  const router = useRouter();
  const params = useSearchParams();
  const view = (params.get("view") as "board" | "list") ?? "board";
  const pipelines = useResource<Pipeline[]>("/pipelines");
  const [pipelineId, setPipelineId] = useState("");
  const [owner, setOwner] = useState("");
  const [creating, setCreating] = useState(false);
  const { members } = useMembers();
  const pipeline =
    pipelines.data?.find((p) => p.id === pipelineId) ??
    pipelines.data?.find((p) => p.is_default) ??
    pipelines.data?.[0];

  return (
    <>
      <PageHeader
        title="Deals"
        description="Your sales pipeline. Drag a deal to another stage, or use its Move menu."
        actions={
          <>
            {can("crm:export") ? <ExportButton entity="deals" /> : null}
            {can("deal:write") ? (
              <Button variant="primary" onClick={() => setCreating(true)}>
                New deal
              </Button>
            ) : null}
          </>
        }
      />
      <div className={s.toolbar}>
        <Tabs
          label="View"
          value={view}
          options={[
            { value: "board", label: "Board" },
            { value: "list", label: "List" },
          ]}
          onChange={(v) => router.replace(`/deals${v === "list" ? "?view=list" : ""}`)}
        />
        {pipelines.data && pipelines.data.length > 1 ? (
          <Select
            aria-label="Pipeline"
            value={pipeline?.id ?? ""}
            onChange={(e) => setPipelineId(e.target.value)}
          >
            {pipelines.data.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        ) : null}
        <MemberSelect
          id="deal_owner_filter"
          value={owner}
          onChange={setOwner}
          members={members}
          allowAll="Any owner"
        />
      </div>
      {pipelines.error ? <Alert>{pipelines.error.message}</Alert> : null}
      {!pipeline ? (
        <Loading />
      ) : view === "board" ? (
        <BoardView pipeline={pipeline} owner={owner} key={`${pipeline.id}-${owner}`} />
      ) : (
        <ListView pipelineId={pipeline.id} owner={owner} />
      )}
      <DealDialog
        open={creating}
        onClose={() => setCreating(false)}
        onSaved={(d) => router.push(`/deals/${d.id}`)}
      />
    </>
  );
}

function BoardView({ pipeline, owner }: { pipeline: Pipeline; owner: string }) {
  const { can } = useSession();
  const board = useResource<Board>(`/pipelines/${pipeline.id}/board${qs({ owner_member_id: owner })}`);
  const [dragging, setDragging] = useState<Deal | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [lost, setLost] = useState<{ deal: Deal; stage: Stage } | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const canMove = can("deal:write");

  async function move(deal: Deal, stage: Stage, lostReason?: string) {
    if (deal.stage_id === stage.id) return;
    if (stage.kind === "lost" && !lostReason) {
      setReason("");
      setLost({ deal, stage });
      return;
    }
    setError(null);
    try {
      await apiPost(`/deals/${deal.id}/move`, {
        stage_id: stage.id,
        ...(lostReason ? { lost_reason: lostReason } : {}),
      });
      setLost(null);
    } catch (e) {
      setError(e instanceof ApiError ? `${deal.name}: ${e.message}` : "Could not move the deal");
    }
    await board.reload();
  }

  if (board.loading && !board.data) return <Loading />;
  if (board.error || !board.data) return <Alert>{board.error?.message ?? "Could not load the board"}</Alert>;
  const stages = board.data.stages;
  const empty = stages.every((st) => st.deal_count === 0);

  return (
    <>
      {error ? <Alert>{error}</Alert> : null}
      {empty ? (
        <EmptyState
          title="No deals in this pipeline yet"
          body="Create a deal, or convert a qualified lead with a deal."
        />
      ) : null}
      <div className={s.board} aria-label={`${pipeline.name} board`}>
        {stages.map((st) => (
          <section
            key={st.id}
            aria-label={st.name}
            className={`${s.column} ${over === st.id ? s.columnOver : ""}`}
            onDragOver={(e) => {
              if (!dragging || !canMove) return;
              e.preventDefault();
              setOver(st.id);
            }}
            onDragLeave={() => setOver((o) => (o === st.id ? null : o))}
            onDrop={(e) => {
              e.preventDefault();
              setOver(null);
              if (dragging) void move(dragging, st);
              setDragging(null);
            }}
          >
            <header className={s.columnHead}>
              <h3>
                <span>{st.name}</span>
                <span className="muted">{st.deal_count}</span>
              </h3>
              <p
                title={`Total ${formatMoneyList(st.totals)}, weighted at ${st.probability}%`}
              >
                {st.totals.length ? formatMoneyList(st.totals, true) : "—"}
                {st.kind === "open" && st.totals.length
                  ? ` · weighted ${formatMoneyList(
                      st.totals.map((t) => ({ currency: t.currency, value: t.weighted_value })),
                      true,
                    )}`
                  : ""}
              </p>
            </header>
            <div className={s.cards}>
              {st.deals.map((d) => (
                <article
                  key={d.id}
                  className={s.card}
                  draggable={canMove}
                  onDragStart={() => setDragging(d)}
                  onDragEnd={() => setDragging(null)}
                  aria-label={d.name}
                >
                  <Link href={`/deals/${d.id}`}>{d.name}</Link>
                  <div className="muted" style={{ fontSize: 12 }}>
                    {d.company_name}
                  </div>
                  <div className={s.cardMeta}>
                    <span>{formatMoney(d.value, d.currency)}</span>
                    <span>{d.expected_close_date ? formatDate(d.expected_close_date) : d.number}</span>
                  </div>
                  {canMove ? (
                    <Select
                      className={s.cardMove}
                      aria-label={`Move ${d.name}`}
                      value={d.stage_id}
                      onChange={(e) => {
                        const target = stages.find((x) => x.id === e.target.value);
                        if (target) void move(d, target);
                      }}
                    >
                      {stages.map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.id === d.stage_id ? `In ${x.name}` : `Move to ${x.name}`}
                        </option>
                      ))}
                    </Select>
                  ) : null}
                </article>
              ))}
              {st.deal_count > st.deals.length ? (
                <p className="muted" style={{ fontSize: 12, textAlign: "center" }}>
                  +{st.deal_count - st.deals.length} more in the list view
                </p>
              ) : null}
            </div>
          </section>
        ))}
      </div>
      <Dialog open={lost !== null} title="Mark deal as lost" onClose={() => setLost(null)}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (lost) void move(lost.deal, lost.stage, reason);
          }}
        >
          <Field
            label="Why was it lost?"
            htmlFor="deal_lost_reason"
            hint="e.g. price, chose a competitor, no decision"
          >
            <Textarea id="deal_lost_reason" value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
          <Actions>
            <Button type="button" onClick={() => setLost(null)}>
              Cancel
            </Button>
            <Button type="submit" variant="danger" disabled={!reason.trim()}>
              Mark lost
            </Button>
          </Actions>
        </form>
      </Dialog>
    </>
  );
}

function ListView({ pipelineId, owner }: { pipelineId: string; owner: string }) {
  const { nameOf } = useMembers();
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const search = useDebounced(q);
  const list = usePaged<Deal>(
    `/deals${qs({ pipeline_id: pipelineId, owner_member_id: owner, q: search, status })}`,
  );
  return (
    <>
      <div className={s.toolbar}>
        <Input
          className={s.search}
          type="search"
          placeholder="Search deal, number, company"
          aria-label="Search deals"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <Select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Open, won and lost</option>
          <option value="open">Open</option>
          <option value="won">Won</option>
          <option value="lost">Lost</option>
        </Select>
      </div>
      {list.loading && !list.items.length ? (
        <Loading />
      ) : !list.items.length ? (
        <EmptyState title="No deals" body="No deals match these filters." />
      ) : (
        <Table
          label="Deals"
          head={
            <tr>
              <th>Deal</th>
              <th>Company</th>
              <th>Stage</th>
              <th className="num">Value</th>
              <th>Expected close</th>
              <th>Owner</th>
            </tr>
          }
        >
          {list.items.map((d) => (
            <tr key={d.id}>
              <td>
                <Link href={`/deals/${d.id}`} className={s.cellMain}>
                  {d.name}
                </Link>
                <span className={s.cellSub}>{d.number}</span>
              </td>
              <td>
                <Link href={`/companies/${d.company_id}`}>{d.company_name}</Link>
              </td>
              <td>
                {d.status === "open" ? (
                  d.stage_name
                ) : (
                  <Badge tone={DEAL_STATUS[d.status].tone}>{DEAL_STATUS[d.status].label}</Badge>
                )}
              </td>
              <td className="num">{formatMoney(d.value, d.currency)}</td>
              <td>{formatDate(d.expected_close_date)}</td>
              <td>{nameOf(d.owner_member_id)}</td>
            </tr>
          ))}
        </Table>
      )}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={() => void list.loadMore()} />
    </>
  );
}
