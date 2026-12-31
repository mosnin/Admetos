import { useId } from "react";
import { Check } from "lucide-react";
import { Avatar } from "../apollo/components/Avatar";
import type { AgentState } from "../client/types";
import { useShell } from "../lib/shell-context";
import { ORB_PALETTE, orbIdentity } from "./orb/palette";

type Identity = { id: string; name?: string; state?: AgentState; orb?: number };

// Preserve the identity color shared with Accounts and Messaging in the frame
// around the Orbit mesh. The avatar itself stays stable across name changes.
export function Orb({ agent, size = 24, label }: { agent: Identity; size?: number; label?: string }) {
  const primary = useShell().setup?.agent;
  const index = agent.orb ?? (primary?.id === agent.id ? primary.orb : orbIdentity(agent.id).index);
  const color = ORB_PALETTE[index] ?? ORB_PALETTE[0]!;
  return <span className="agent-avatar" style={{
    width: size, height: size, padding: Math.max(1.5, size / 13),
    background: `linear-gradient(130deg, ${color.a}, ${color.b})`,
  }}>
    <Avatar seed={agent.id} name={label || agent.name || "Agent"} width={size}
      className="size-full overflow-hidden" decorative={!label && !agent.name}/>
  </span>;
}

export function ColourPicker({ agent, label, disabled, onPick }: {
  agent: Identity; label: string; disabled?: boolean; onPick: (orb: number) => void;
}) {
  const name = useId();
  const current = agent.orb ?? orbIdentity(agent.id).index;
  return <fieldset className="agent-colors" disabled={disabled}>
    <legend>{label}</legend>
    <div>
      {ORB_PALETTE.map(({ a, b, name: title }, i) => <label key={title} title={title}
        style={{ background: `linear-gradient(135deg, ${a}, ${b})` }}>
        <input type="radio" name={name} className="sr-only" checked={current === i}
          value={i} onChange={() => onPick(i)} aria-label={title}/>
        {current === i && <Check size={16} aria-hidden/>}
      </label>)}
    </div>
  </fieldset>;
}
