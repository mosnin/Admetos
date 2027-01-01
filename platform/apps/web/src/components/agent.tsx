import { RowAction } from "./actions";
// Preserve each agent’s chosen identity across products.
import type { Agent, AgentState } from "../client/types";
import { Avatar } from "../../.apollo/build/controls";
import { ORB_PALETTE, orbIdentity, type OrbSize } from "./orb/palette";
import { Clock, type OrbitIcon as Icon, Pause, Play, CircleSubtract as Stopped } from "@orbit/core/icons";
import { Badge, type BadgeTone } from "./ui";

export const STATE_WORD: Record<AgentState, string> = { working: "Working", idle: "Idle", paused: "Paused", offline: "Offline" };
const STATE_LOOK: Record<AgentState, { icon: Icon; tone: BadgeTone }> = {
  working: { icon: Play, tone: "accent" },
  idle: { icon: Clock, tone: "muted" },
  paused: { icon: Pause, tone: "warn" },
  offline: { icon: Stopped, tone: "muted" },
};

export function Orb({ agent, size = 24, label }: { agent: Pick<Agent, "id"> & { state?: AgentState; orb?: number }; size?: OrbSize; label?: string }) {
  const color = agent.orb === undefined ? orbIdentity(agent.id).swatch : ORB_PALETTE[agent.orb % ORB_PALETTE.length];
  return (
    <Avatar name={label} aria-hidden={label ? undefined : true} seed={agent.id} kind="agent" shape="square"
      size={size >= 40 ? 40 : size >= 32 ? 32 : size >= 24 ? 24 : 20} color={color?.a}
      working={agent.state === "working"} style={{width:size, height:size}} />
  );
}

/** The colours a person may give a new agent: the shared orb palette, in its order. */
export const ORB_CHOICES = ORB_PALETTE.map((s, i) => ({ index: i, name: s.name }));

/**
 * The twelve colours an agent may wear, drawn as its own face in each (never a swatch dot), one choice of
 * twelve. The checked one is the colour it wears now: the chosen one, or the one its id gives.
 */
export function ColourPicker({ agent, label, disabled, onPick }: { agent: Pick<Agent, "id" | "name"> & { orb?: number }; label: string; disabled?: boolean; onPick: (orb: number) => void }) {
  const current = agent.orb ?? orbIdentity(agent.id).index;
  return (
    <div role="radiogroup" aria-label={label} className="face-pick">
      {ORB_CHOICES.map((c) => (
        <RowAction
          key={c.index}
          type="button"
          role="radio"
          aria-checked={current === c.index}
          aria-label={`${agent.name} in colour ${c.index + 1}`}
          disabled={disabled}
          onClick={() => current !== c.index && onPick(c.index)}
          className="face-pick-o press"
        >
          <Orb agent={{ id: agent.id, orb: c.index }} size={24} />
        </RowAction>
      ))}
    </div>
  );
}

/** An agent's state as a word with a glyph on a tint, the same chip a run's state uses. */
export function AgentStateChip({ state }: { state: AgentState }) {
  const s = STATE_LOOK[state];
  return (
    <Badge tone={s.tone} icon={s.icon}>
      {STATE_WORD[state]}
    </Badge>
  );
}

/** How a set of agents splits across states, as one bar of proportional segments. */
export function StateBar({ agents }: { agents: Agent[] }) {
  const order: AgentState[] = ["working", "idle", "paused", "offline"];
  return (
    <span className="stbar" role="img" aria-label={order.map((s) => `${agents.filter((a) => a.state === s).length} ${STATE_WORD[s].toLowerCase()}`).join(", ")}>
      {order.map((s) => {
        const n = agents.filter((a) => a.state === s).length;
        return n ? <i key={s} data-state={s} style={{ flexGrow: n }} /> : null;
      })}
    </span>
  );
}

/** Share of graded claims that were met, or null when nothing was graded. */
export function metShare(a: Pick<Agent, "scorecard">): number | null {
  const s = a.scorecard;
  if (!s) return null;
  const graded = s.met + s.missed + s.refuted;
  return graded ? s.met / graded : null;
}

/** How many agents there are and who owns them. The sidebar count and every Members count come from here. */
export function agentCounts(agents: Agent[]) {
  const byOwner = new Map<string, number>();
  for (const a of agents) if (a.owner) byOwner.set(a.owner.id, (byOwner.get(a.owner.id) ?? 0) + 1);
  let owned = 0;
  for (const k of byOwner.values()) owned += k;
  return { total: agents.length, owned, byOwner };
}
