import { RowAction } from "./actions";
// A held call waiting on people (ADR 0026), drawn the same on Home, in an agent's page, in chat and in
// Governance: what it does, who asked, what it reaches and costs, whether it can be undone, and one vote.
// The full queue and history live in Accounts (the approvals console); this is the one-tap answer.
import { useState } from "react";
import type { Approval } from "../client/types";
import { ClientError } from "../client/port";
import { intentKey, useClient, useOnline } from "../lib/data";
import { appName, left, money, now, reachesOutTo, relative, short } from "../lib/format";
import { Orb } from "./agent";
import { BrandLogo } from "./brand-logo";
import { WorkspaceHourglass as Hourglass } from "@orbit/core/icons";
import { Discussion, PresenceStack } from "./collab";
import { Badge, type BadgeTone, Button } from "./ui";
import { GroupRow, MetaPill } from "./group-list";
import { Sheet } from "./sheet";

const EFFECT_WORD: Record<Approval["effect"], string> = { read: "Reads", write: "Changes records", destructive: "Cannot be undone", external: "Reaches people outside" };

export function reachLine(a: Approval): string {
  const parts = [`${a.agent.name} in ${appName(a.app)}`];
  if (a.reach !== null) parts.push(`${a.reach} ${a.reach === 1 ? "record" : "records"}`);
  if (a.costMicros) parts.push(`up to ${money(a.costMicros)}`);
  parts.push(a.undoable ? "undoable" : "not undoable");
  return parts.join(", ");
}

export function useVote(onDone: (a: Approval) => void) {
  const client = useClient();
  const online = useOnline();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const vote = async (a: Approval, v: "approve" | "deny") => {
    setBusy(`${a.handle}:${v}`);
    setError(null);
    try {
      onDone(await client.decide(a.handle, v, intentKey()));
    } catch (e) {
      setError(e instanceof ClientError && e.code === "pending" ? "Voting from here is not connected yet. Use the queue in Accounts." : "The vote did not go through. Try again.");
    } finally {
      setBusy(null);
    }
  };
  return { vote, busy, error, online };
}

export function ApprovalRow({ a, onDone, onOpen }: { a: Approval; onDone: (a: Approval) => void; onOpen: () => void }) {
  const { vote, busy, online } = useVote(onDone);
  return (
    <GroupRow
      onClick={onOpen}
      lead={<Orb agent={{ id: a.agent.id, state: "working" }} />}
      title={a.summary}
      meta={<MetaPill>{reachLine(a)}</MetaPill>}
      right={
        a.mayVote ? (
          <span className="flex gap-1.5" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
            <Button size="sm" variant="ghost" disabled={!online || busy !== null} onClick={() => vote(a, "deny")}>
              Deny
            </Button>
            <Button size="sm" variant="primary" disabled={!online || busy !== null} onClick={() => vote(a, "approve")}>
              Approve
            </Button>
          </span>
        ) : (
          <MetaPill>{a.votesNeeded > 0 ? `${a.votesNeeded} more needed` : "Decided"}</MetaPill>
        )
      }
    />
  );
}

export const EFFECT_CHIP: Record<Approval["effect"], { word: string; tone: BadgeTone }> = {
  read: { word: "Reads only", tone: "muted" },
  write: { word: "Changes records", tone: "muted" },
  destructive: { word: "Destructive", tone: "danger" },
  external: { word: "Reaches outside", tone: "warn" },
};

/** The held call as a card in the "needs you" strip: who, what, reach, cost, time left, and the vote. */
export function ApprovalCard({ a, onDone, onOpen }: { a: Approval; onDone: (a: Approval) => void; onOpen: () => void }) {
  const { vote, busy, error, online } = useVote(onDone);
  const soon = Date.parse(a.expiresAt) - now() < 60 * 60_000;
  const effect = EFFECT_CHIP[a.effect];
  const target = reachesOutTo(a.tool);
  return (
    <article className="ac rounded-xl" aria-label={a.summary}>
      <header className="ac-h">
        <Orb agent={{ id: a.agent.id, state: "working" }} size={24} />
        <span className="min-w-0 flex-1">
          <span className="cell-t">{a.agent.name}</span>
          <span className="cell-s">
            Asked {short(a.requestedAt) === "now" ? "just now" : `${short(a.requestedAt)} ago`}
          </span>
        </span>
        <Badge tone={soon ? "warn" : "muted"} icon={Hourglass}>
          {left(a.expiresAt)}
        </Badge>
      </header>
      <RowAction type="button" className="ac-s" onClick={onOpen}>
        {a.summary}
      </RowAction>
      <div className="ac-f">
        {target ? (
          <span className="ac-app">
            <BrandLogo brand={target} size={16} />
            {appName(target)}
            <span className="text-faint">via {appName(a.app)}</span>
          </span>
        ) : (
          <span className="ac-app">
            <BrandLogo brand={a.app} size={16} />
            {appName(a.app)}
          </span>
        )}
        <Badge tone={effect.tone}>{effect.word}</Badge>
        {a.reach !== null ? <Badge>{`${a.reach} ${a.reach === 1 ? "record" : "records"}`}</Badge> : null}
        {a.costMicros ? <Badge>{`Up to ${money(a.costMicros)}`}</Badge> : null}
        <Badge>{a.undoable ? "Undoable" : "No undo"}</Badge>
      </div>
      <footer className="ac-v">
        {error ? (
          <span role="alert" className="mr-auto min-w-0 truncate text-[0.75rem] text-destructive">
            {error}
          </span>
        ) : (
          <span className="t-meta mr-auto tabular text-faint">{a.votesNeeded > 1 ? `${a.votesNeeded} votes needed` : "Your vote decides"}</span>
        )}
        {a.mayVote ? (
          <>
            <Button size="sm" variant="ghost" disabled={!online || busy !== null} onClick={() => vote(a, "deny")}>
              Deny
            </Button>
            <Button size="sm" variant="primary" disabled={!online || busy !== null} onClick={() => vote(a, "approve")}>
              Approve
            </Button>
          </>
        ) : (
          <MetaPill>{a.votesNeeded > 0 ? `${a.votesNeeded} more needed` : "Decided"}</MetaPill>
        )}
      </footer>
    </article>
  );
}

export function ApprovalSheet({ a, onClose, onDone, queueHref }: { a: Approval | null; onClose: () => void; onDone: (a: Approval) => void; queueHref: string }) {
  const { vote, busy, error, online } = useVote((x) => {
    onDone(x);
    onClose();
  });
  const subject = a ? { kind: "approval" as const, id: a.handle, title: a.summary } : null;
  return (
    <Sheet
      open={a !== null}
      onClose={onClose}
      title={a?.summary ?? ""}
      aside={<PresenceStack subject={subject} />}
      footer={
        a ? (
          <>
            <a className="press mr-auto inline-flex h-8 items-center px-1 text-[0.8125rem] text-muted-foreground hover:text-foreground max-sm:hidden" href={queueHref}>
              Open the queue
            </a>
            {a.mayVote && a.status === "pending" ? (
              <>
                <Button size="lg" variant="danger" disabled={!online || busy !== null} onClick={() => vote(a, "deny")}>
                  Deny
                </Button>
                <Button size="lg" variant="primary" disabled={!online || busy !== null} onClick={() => vote(a, "approve")}>
                  Approve
                </Button>
              </>
            ) : null}
          </>
        ) : null
      }
    >
      {a ? (
        <div className="grid gap-4 px-5 py-4">
          <div className="flex items-center gap-3">
            <Orb agent={{ id: a.agent.id, state: "working" }} size={40} />
            <div className="min-w-0">
              <div className="font-medium">{a.agent.name}</div>
              <div className="t-meta text-faint">
                Asked {relative(a.requestedAt)} in {appName(a.app)}
              </div>
            </div>
          </div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 rounded-xl bg-subtle px-4 py-3 text-[0.8125rem]">
            <dt className="text-faint">Tool</dt>
            <dd className="font-mono text-[0.78125rem]">{a.tool}</dd>
            <dt className="text-faint">Effect</dt>
            <dd>{EFFECT_WORD[a.effect]}</dd>
            {a.reach !== null ? (
              <>
                <dt className="text-faint">Reach</dt>
                <dd className="tabular">{a.reach} {a.reach === 1 ? "record" : "records"}</dd>
              </>
            ) : null}
            <dt className="text-faint">Cost</dt>
            <dd className="tabular">{a.costMicros ? `Up to ${money(a.costMicros)}` : "None"}</dd>
            <dt className="text-faint">Undo</dt>
            <dd>{a.undoable ? "Admetos can undo it" : "It cannot be undone"}</dd>
            <dt className="text-faint">Expires</dt>
            <dd>{relative(a.expiresAt)}</dd>
            {a.votesNeeded > 1 ? (
              <>
                <dt className="text-faint">Votes</dt>
                <dd className="tabular">{a.votesNeeded} people must approve</dd>
              </>
            ) : null}
          </dl>
          {error ? (
            <p role="alert" className="text-[0.8125rem] text-destructive">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
      {a ? <Discussion subject={subject} /> : null}
    </Sheet>
  );
}
