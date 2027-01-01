import type { Agent, AgentState } from '../client/types'
import { Avatar } from '@orbit/core/screens/avatar-clean'
import { AGENT_COLORS } from '@admetos/contracts'
export function Orb({
  agent,
  size = 24,
  label,
}: {
  agent: { id: string; name?: string; state?: AgentState; orb?: number }
  size?: number
  label?: string
}) {
  return (
    <Avatar
      name={label ?? agent.name ?? 'Agent'}
      kind="agent"
      seed={agent.orb == null ? agent.id : AGENT_COLORS[agent.orb]}
      size={size >= 40 ? 40 : size >= 32 ? 32 : size >= 24 ? 24 : 20}
      working={agent.state === 'working'}
    />
  )
}
export function metShare(a: Pick<Agent, 'scorecard'>): number | null {
  const s = a.scorecard
  if (!s) return null
  const graded = s.met + s.missed + s.refuted
  return graded ? s.met / graded : null
}

/** How many agents there are and who owns them. The sidebar count and every Members count come from here. */
export function agentCounts(agents: Agent[]) {
  const byOwner = new Map<string, number>()
  for (const a of agents)
    if (a.owner) byOwner.set(a.owner.id, (byOwner.get(a.owner.id) ?? 0) + 1)
  let owned = 0
  for (const k of byOwner.values()) owned += k
  return { total: agents.length, owned, byOwner }
}
