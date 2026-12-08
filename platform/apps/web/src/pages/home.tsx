// Screen: anyone asks "what needs me now?". Primary: answer the oldest waiting decision. Behind a disclosure:
// what changed since they were last here (folds), the full queue (Accounts).
// Adapted from yoji (Apache-2.0): grouped list with sticky group headers.
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import type { Approval, Home as HomeData } from "../client/types";
import { Orb } from "../components/agent";
import { ApprovalRow, ApprovalSheet } from "../components/approval";
import { Agents, ArrowRight, Billing, Connections, Warning } from "../components/icons";
import { LiveNumber } from "../components/live-number";
import { Load } from "../components/load";
import { EmptyLine, Group, Row, ViewHeader } from "../components/ui";
import { useResource } from "../lib/data";
import { short } from "../lib/format";
import { accountsUrl } from "../lib/links";
import { useShell } from "../shell";
import { WorkRow } from "./work";

export function subtitle(h: HomeData): string {
  const waiting = h.waiting.filter((a) => a.mayVote).length;
  const parts: string[] = [];
  if (waiting) parts.push(`${waiting} ${waiting === 1 ? "decision waits" : "decisions wait"} on you`);
  if (h.live.length) parts.push(`${h.live.length} ${h.live.length === 1 ? "agent" : "agents"} working`);
  return parts.join(", ") || "Nothing needs you";
}

export function HomePage() {
  const { openNav, viewer } = useShell();
  const home = useResource("home", (c) => c.home());
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState<Approval | null>(null);
  const resolve = (a: Approval) => home.status === "ready" && home.set({ ...home.data, waiting: home.data.waiting.map((w) => (w.handle === a.handle ? a : w)).filter((w) => w.status === "pending") });
  const deep = params.get("approval");
  const shown = open ?? (deep && home.status === "ready" ? (home.data.waiting.find((a) => a.handle === deep) ?? null) : null);

  return (
    <>
      <ViewHeader title="Home" sub={home.status === "ready" ? subtitle(home.data) : undefined} onMenu={openNav} />
      <div className="panel-scroll">
        <Load r={home}>
          {(h) => {
            const fresh = !h.setup.agents;
            return (
              <div className="tl">
                {!h.setup.agents || !h.setup.connections || !h.setup.budget ? <Setup setup={h.setup} first={fresh} /> : null}
                {h.waiting.length ? (
                  <Group title="Waiting on you" count={<LiveNumber value={h.waiting.length} />}>
                    {h.waiting.map((a) => (
                      <ApprovalRow key={a.handle} a={a} onDone={resolve} onOpen={() => setOpen(a)} />
                    ))}
                  </Group>
                ) : null}
                {h.exceptions.length ? (
                  <Group title="Needs a look" count={h.exceptions.length}>
                    {h.exceptions.map((x) => (
                      <Row key={x.id} href={x.href} lead={<Warning size={16} className="text-warning" />} title={x.text} end={<span className="t-meta text-faint">{short(x.at)}</span>} />
                    ))}
                  </Group>
                ) : null}
                {h.live.length ? (
                  <Group title="Working now" count={<LiveNumber value={h.live.length} />}>
                    {h.live.map((a) => (
                      <Row key={a.id} href={`/agents/${a.id}`} lead={<Orb agent={a} />} title={a.name} sub={<span className="t-shimmer">{a.doing}</span>} end={<span className="t-meta text-faint">{a.home.label}</span>} />
                    ))}
                  </Group>
                ) : null}
                {!fresh ? (
                  <Group title="Since you were here" count={h.changes.length || undefined} actions={<Link to="/work" className="press grid h-6 place-items-center rounded-lg px-2 text-[0.75rem] text-muted-foreground hover:bg-[var(--section)]">All work</Link>}>
                    {h.changes.length ? h.changes.map((w) => <WorkRow key={w.id} w={w} />) : <EmptyLine>Nothing changed across your products.</EmptyLine>}
                  </Group>
                ) : null}
              </div>
            );
          }}
        </Load>
      </div>
      <ApprovalSheet
        a={shown}
        onClose={() => {
          setOpen(null);
          if (deep) setParams({}, { replace: true });
        }}
        onDone={resolve}
        queueHref={viewer ? accountsUrl(viewer.workspace, "approvals") : "#"}
      />
    </>
  );
}

/** First run: three real rows, each closing itself when its state is true (read from the platform). */
function Setup({ setup, first }: { setup: HomeData["setup"]; first: boolean }) {
  const steps = [
    { done: setup.agents, to: "/agents?add=1", icon: Agents, title: "Bring your first agent", sub: "Made in Govern, running in a product, or from another platform" },
    { done: setup.connections, to: "/connections", icon: Connections, title: "Connect a tool it can use", sub: "GitHub, Vercel, Cloudflare, Gmail and more" },
    { done: setup.budget, to: "/billing", icon: Billing, title: "Set what it may spend", sub: "A daily or monthly limit it cannot pass" },
  ];
  const left = steps.filter((s) => !s.done).length;
  return (
    <Group title={first ? "Get set up" : "Finish setting up"} count={`${3 - left} of 3`}>
      {steps.map((s) =>
        s.done ? (
          <Row key={s.title} lead={<s.icon size={16} className="text-success" />} title={<span className="text-faint line-through">{s.title}</span>} end={<span className="t-meta text-success">Done</span>} />
        ) : (
          <Row key={s.title} href={s.to} lead={<s.icon size={16} />} title={s.title} sub={s.sub} end={<ArrowRight size={16} className="text-faint" />} />
        ),
      )}
    </Group>
  );
}
