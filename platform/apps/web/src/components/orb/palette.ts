import { AGENT_COLORS, agentColorFor } from '@admetos/contracts'
// Stored identity names, independent of Apollo's avatar presentation.
export const ORB_PALETTE = AGENT_COLORS.map((name) => ({ name }))
export const orbIdentity = (id: string) => ({
  swatch: { name: agentColorFor(id) },
})
