// A held call waiting on people (ADR 0026), drawn the same on Home, in an agent's page, in chat and in
// Governance: what it does, who asked, what it reaches and costs, whether it can be undone, and one vote.
// The full queue and history live in Accounts (the approvals console); this is the one-tap answer.
import { useState } from "react";
import type { Approval } from "../client/types";
import { ClientError } from "../client/port";
import { intentKey, useClient, useOnline } from "../lib/data";
import { appName, money, relative } from "../lib/format";
import { Orb } from "./agent";
import { Button, Pill, Row, Sheet } from "./ui";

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
    <Row
      onClick={onOpen}
      lead={<Orb agent={{ id: a.agent.id, state: "working" }} />}
      title={a.summary}
      sub={reachLine(a)}
      end={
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
          <Pill>{a.votesNeeded > 0 ? `${a.votesNeeded} more needed` : "Decided"}</Pill>
        )
      }
    />
  );
}

export function ApprovalSheet({ a, onClose, onDone, queueHref }: { a: Approval | null; onClose: () => void; onDone: (a: Approval) => void; queueHref: string }) {
  const { vote, busy, error, online } = useVote((x) => {
    onDone(x);
    onClose();
  });
  return (
    <Sheet
      open={a !== null}
      onClose={onClose}
      title={a?.summary ?? ""}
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
    </Sheet>
  );
}
