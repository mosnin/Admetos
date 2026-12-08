// Screen: an owner or admin asks "what may my agents do, and what did they ask?". Primary: answer a held call.
// Behind a disclosure: mandates, rules and the audit trail are one tab each; the full queue, history and
// audit export live in the Accounts console, which this links to rather than rebuilding.
// Adapted from yoji (Apache-2.0): grouped list with sticky group headers.
import { useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import type { Approval, Mandate } from "../client/types";
import { ApprovalRow, ApprovalSheet } from "../components/approval";
import { Orb } from "../components/agent";
import { Load } from "../components/load";
import { Button, EmptyLine, EmptyState, Group, Pill, Row, Segmented, ViewHeader } from "../components/ui";
import { intentKey, useClient, useOnline, useResource } from "../lib/data";
import { relative, short } from "../lib/format";
import { accountsUrl } from "../lib/links";
import { useShell } from "../shell";

type Tab = "approvals" | "mandates" | "rules" | "audit";
const TABS: { value: Tab; label: string }[] = [
  { value: "approvals", label: "Asks" },
  { value: "mandates", label: "Mandates" },
  { value: "rules", label: "Rules" },
  { value: "audit", label: "Audit" },
];

export function GovernancePage() {
  const { openNav, viewer } = useShell();
  const location = useLocation();
  const navigate = useNavigate();
  const tab: Tab = location.pathname.endsWith("/mandates") ? "mandates" : location.pathname.endsWith("/rules") ? "rules" : location.pathname.endsWith("/audit") ? "audit" : "approvals";
  const link = (s: "approvals" | "audit") => (viewer ? accountsUrl(viewer.workspace, s) : undefined);
  return (
    <>
      <ViewHeader
        title="Governance"
        sub="What agents may do, and what they asked"
        onMenu={openNav}
        actions={<Segmented label="Section" value={tab} onChange={(t) => navigate(t === "approvals" ? "/governance" : `/governance/${t}`)} options={TABS} />}
      />
      <div className="panel-scroll">
        {tab === "approvals" ? <Asks queue={link("approvals")} /> : tab === "mandates" ? <Mandates /> : tab === "rules" ? <Rules /> : <Audit full={link("audit")} />}
      </div>
    </>
  );
}

function ConsoleLink({ href, children }: { href: string | undefined; children: string }) {
  return href ? (
    <a href={href} className="press grid h-6 place-items-center rounded-lg px-2 text-[0.75rem] text-muted-foreground hover:bg-[var(--section)]">
      {children}
    </a>
  ) : null;
}

function Asks({ queue }: { queue: string | undefined }) {
  const waiting = useResource("approvals:waiting", (c) => c.approvals("waiting"));
  const decided = useResource("approvals:decided", (c) => c.approvals("decided"));
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState<Approval | null>(null);
  const deep = params.get("approval");
  const shown = open ?? (deep && waiting.status === "ready" ? (waiting.data.find((a) => a.handle === deep) ?? null) : null);
  const resolve = (a: Approval) => waiting.status === "ready" && waiting.set(waiting.data.map((w) => (w.handle === a.handle ? a : w)).filter((w) => w.status === "pending"));
  return (
    <>
      <Load r={waiting}>
        {(list) => (
          <div className="tl">
            <Group title="Waiting" count={list.length} actions={<ConsoleLink href={queue}>Full queue</ConsoleLink>}>
              {list.length ? list.map((a) => <ApprovalRow key={a.handle} a={a} onDone={resolve} onOpen={() => setOpen(a)} />) : <EmptyLine>Nothing is waiting. When an agent asks before it acts, it shows up here.</EmptyLine>}
            </Group>
            {decided.status === "ready" && decided.data.length ? (
              <Group title="Decided" count={decided.data.length} defaultOpen={false}>
                {decided.data.map((a) => (
                  <Row key={a.handle} lead={<Orb agent={{ id: a.agent.id }} />} title={a.summary} sub={`${a.agent.name}, ${relative(a.requestedAt)}`} end={<Pill tone={a.status === "denied" || a.status === "failed" ? "danger" : undefined}>{decidedWord(a)}</Pill>} />
                ))}
              </Group>
            ) : null}
          </div>
        )}
      </Load>
      <ApprovalSheet
        a={shown}
        onClose={() => {
          setOpen(null);
          if (deep) setParams({}, { replace: true });
        }}
        onDone={resolve}
        queueHref={queue ?? "#"}
      />
    </>
  );
}

export function decidedWord(a: Pick<Approval, "status">): string {
  return { pending: "Waiting", approved: "Approved", denied: "Denied", expired: "Expired", executed: "Ran", failed: "Failed", refused: "Refused" }[a.status];
}

function Mandates() {
  const r = useResource("mandates", (c) => c.mandates());
  const client = useClient();
  const online = useOnline();
  const [params] = useSearchParams();
  const focus = params.get("mandate");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const revoke = async (m: Mandate) => {
    if (r.status !== "ready") return;
    setBusy(m.id);
    setError(null);
    try {
      const next = await client.revokeMandate(m.id, intentKey());
      r.set(r.data.map((x) => (x.id === m.id ? next : x)));
    } catch {
      setError("The mandate was not revoked. Try again.");
    } finally {
      setBusy(null);
    }
  };
  return (
    <Load r={r}>
      {(list) =>
        list.length ? (
          <div className="tl">
            {error ? <p role="alert" className="px-6 py-2 text-[0.8125rem] text-destructive">{error}</p> : null}
            {(["granted", "revoked"] as const).map((status) => {
              const rows = list.filter((m) => m.status === status);
              if (!rows.length) return null;
              return (
                <Group key={status} title={status === "granted" ? "Standing" : "Revoked"} count={rows.length} defaultOpen={status === "granted"}>
                  {rows.map((m) => (
                    <Row
                      key={m.id}
                      lead={<Orb agent={{ id: m.agent.id }} />}
                      title={
                        <>
                          {m.agent.name} <span className={m.id === focus ? "text-primary" : "text-muted-foreground"}>may {m.tools.join(", ")}</span>
                        </>
                      }
                      sub={`${m.limits}, ${Math.round(m.usedShare * 100)}% used, until ${short(m.expiresAt)}`}
                      end={
                        status === "granted" ? (
                          <Button size="sm" variant="danger" disabled={!online || busy !== null} onClick={() => revoke(m)}>
                            Revoke
                          </Button>
                        ) : null
                      }
                    />
                  ))}
                </Group>
              );
            })}
          </div>
        ) : (
          <EmptyState title="No standing mandates" line="A mandate lets an agent repeat an approved kind of work within limits, without asking each time." />
        )
      }
    </Load>
  );
}

const DECISION: Record<"allow" | "hold" | "deny", { word: string; tone?: "danger" | "warning" }> = { allow: { word: "Allow" }, hold: { word: "Ask first", tone: "warning" }, deny: { word: "Never", tone: "danger" } };

function Rules() {
  const r = useResource("policies", (c) => c.policies());
  return (
    <Load r={r}>
      {(list) =>
        list.length ? (
          <div className="tl">
            <Group title="Rules" count={list.length}>
              {list.map((p) => (
                <Row key={p.id} title={p.name} sub={p.reading} end={<Pill tone={DECISION[p.decision].tone}>{DECISION[p.decision].word}</Pill>} />
              ))}
            </Group>
          </div>
        ) : (
          <EmptyState title="Default rules" line="Agents read freely, ask before anything that cannot be undone, and never spend past a budget." />
        )
      }
    </Load>
  );
}

function Audit({ full }: { full: string | undefined }) {
  const r = useResource("audit", (c) => c.audit());
  return (
    <Load r={r} rows={8}>
      {(page) =>
        page.items.length ? (
          <div className="tl">
            <Group title="Recent" count={page.items.length} actions={<ConsoleLink href={full}>Full log</ConsoleLink>}>
              {page.items.map((e) => (
                <Row
                  key={e.seq}
                  title={
                    <>
                      {e.actor.name ?? e.actor.kind} <span className="font-mono text-[0.78125rem] text-muted-foreground">{e.action}</span>
                    </>
                  }
                  sub={e.target ?? undefined}
                  end={
                    <>
                      {e.ok ? null : <Pill tone="danger">Refused</Pill>}
                      <span className="t-meta tabular text-faint" title={e.traceId ? `Trace ${e.traceId}` : undefined}>
                        {short(e.at)}
                      </span>
                    </>
                  }
                />
              ))}
            </Group>
          </div>
        ) : (
          <EmptyState title="Nothing recorded yet" line="Every sign-in, grant and agent action is written here and cannot be edited." />
        )
      }
    </Load>
  );
}
