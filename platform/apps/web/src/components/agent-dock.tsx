// The dock: the agents at work, in the sidebar, each opening a side sheet with what it is doing. Ported from
// Podium's specialist dock (components/dock.tsx and the sidebar's DockSection there, our own code). The open
// agent is in the address (`?agent=<id>`), so back closes it and the sidebar, the rail and the sheet agree.
import { Link, useLocation, useSearchParams } from "react-router";
import type { Agent } from "../client/types";
import { money, relative } from "../lib/format";
import { AgentStateChip, Orb } from "./agent";
import { Discussion, PresenceStack } from "./collab";
import { Facts } from "./kit";
import { Sheet } from "./ui";

/** The agents the dock shows: who is working now, at most six. */
export function dockAgents(agents: Agent[]): Agent[] {
  return agents.filter((a) => a.state === "working").slice(0, 6);
}

export function useDockLink() {
  const loc = useLocation();
  const [params] = useSearchParams();
  const open = params.get("agent");
  const href = (id: string) => {
    const next = new URLSearchParams(params);
    next.set("agent", id);
    return `${loc.pathname}?${next}`;
  };
  return { open, href };
}

/** The sheet for the open agent. Mounted once by the shell, for the sidebar and the rail. */
export function AgentDockSheet({ agents }: { agents: Agent[] }) {
  const [params, setParams] = useSearchParams();
  const id = params.get("agent");
  const a = (id && agents.find((x) => x.id === id)) || null;
  const close = () =>
    setParams(
      (p) => {
        p.delete("agent");
        return p;
      },
      { replace: true },
    );
  const subject = a ? { kind: "agent" as const, id: a.id, title: a.name } : null;
  return (
    <Sheet
      side
      open={!!a}
      onClose={close}
      aside={<PresenceStack subject={subject} />}
      title={
        a ? (
          <span className="flex min-w-0 items-center gap-2.5">
            <Orb agent={a} size={24} />
            <span className="truncate">{a.name}</span>
          </span>
        ) : null
      }
    >
      {a ? (
        <div className="flex flex-col gap-4 py-4">
          <div className="flex min-w-0 flex-col gap-2 px-5">
            <span>
              <AgentStateChip state={a.state} />
            </span>
            {a.doing ? <p className={a.state === "working" ? "t-shimmer text-[0.875rem]" : "text-[0.875rem] text-muted-foreground"}>{a.doing}</p> : null}
          </div>
          <Facts
            rows={[
              ["Runs in", a.home.label],
              ["Spend this month", money(a.spendMicros)],
              ["Calls today", String(a.callsToday)],
              ["Last active", a.lastActiveAt ? relative(a.lastActiveAt) : "Not yet"],
            ]}
          />
          <div className="flex gap-2 px-5">
            <Link to={`/chat/${encodeURIComponent(a.id)}`} className="btn btn-primary press rounded-full">
              Message
            </Link>
            <Link to={`/agents/${encodeURIComponent(a.id)}`} className="btn btn-secondary press rounded-full">
              Open agent
            </Link>
          </div>
        </div>
      ) : null}
      {a ? <Discussion subject={subject} /> : null}
    </Sheet>
  );
}
