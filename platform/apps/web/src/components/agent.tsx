// An agent everywhere it appears: its face (seeded by its agt_ id, so it looks the same in every product, or
// in the colour its person chose) and its state as a word. Never a dot (owner's rule): the face's expression
// and the word carry it. Every agent in this app is drawn through Orb below. Faces 64px and up draw the live
// shader body, at most four at once; smaller ones are painted SVG (components/orb/agent-face.tsx).
import type { Agent, AgentState } from "../client/types";
import { AgentFace } from "./orb/agent-face";
import { ORB_PALETTE, orbIdentity, type OrbSize } from "./orb/palette";
import { Clock, type Icon, Pause, Play, Stopped } from "./icons";
import { Chip } from "./kit";

export const STATE_WORD: Record<AgentState, string> = { working: "Working", idle: "Idle", paused: "Paused", offline: "Offline" };
const STATE_LOOK: Record<AgentState, { icon: Icon; tone: "accent" | "warning" | "neutral" }> = {
  working: { icon: Play, tone: "accent" },
  idle: { icon: Clock, tone: "neutral" },
  paused: { icon: Pause, tone: "warning" },
  offline: { icon: Stopped, tone: "neutral" },
};

export function Orb({ agent, size = 24, label }: { agent: Pick<Agent, "id"> & { state?: AgentState; orb?: number }; size?: OrbSize; label?: string }) {
  const color = agent.orb !== undefined ? ORB_PALETTE[agent.orb % ORB_PALETTE.length]?.name : undefined;
  return <AgentFace seed={agent.id} color={color} size={size} state={agent.state ?? "idle"} {...(label ? { label } : {})} />;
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
        <button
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
        </button>
      ))}
    </div>
  );
}

/** An agent's state as a word with a glyph on a tint, the same chip a run's state uses. */
export function AgentStateChip({ state }: { state: AgentState }) {
  const s = STATE_LOOK[state];
  return (
    <Chip tone={s.tone} icon={s.icon}>
      {STATE_WORD[state]}
    </Chip>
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
