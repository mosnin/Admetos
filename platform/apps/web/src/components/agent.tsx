// An agent everywhere it appears: its orb (seeded by its agt_ id, so it looks the same in every product)
// and its state as a word. Never a dot (owner's rule): the orb's state and the word carry it.
import type { Agent, AgentState } from "../client/types";
import { AgentOrb, type OrbSize } from "./agent-orb/AgentOrb";

export const STATE_WORD: Record<AgentState, string> = { working: "Working", idle: "Idle", paused: "Paused", offline: "Offline" };

export function Orb({ agent, size = 24, label }: { agent: Pick<Agent, "id"> & { state?: AgentState }; size?: OrbSize; label?: string }) {
  return <AgentOrb seed={agent.id} size={size} state={agent.state ?? "idle"} label={label} />;
}
