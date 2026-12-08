// The one piece of the shared generative UI layer (GENUI.md) this app draws before it vendors the core:
// a card whose only block is a domain component by id. Domain components carry ids, never content, and
// the record is loaded through the app's normal read path, so this reads nothing the agent wrote except
// the id. Anything else in a program is not drawn (GENUI.md fallback 5): the message's text stands alone.

export type DomainCard = { component: "Approval"; id: string };

const ID = /^[A-Za-z0-9_-]{1,128}$/;

export function domainCard(program: string | undefined): DomainCard | null {
  if (!program || program.length > 12_000) return null;
  const lines = program
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length !== 2) return null;
  const root = /^root\s*=\s*Card\(\s*\[\s*([a-z][a-z0-9_]*)\s*\]\s*\)$/.exec(lines[0]!);
  if (!root) return null;
  const block = /^([a-z][a-z0-9_]*)\s*=\s*Approval\(\s*"([^"]*)"\s*\)$/.exec(lines[1]!);
  if (!block || block[1] !== root[1] || !ID.test(block[2]!)) return null;
  return { component: "Approval", id: block[2]! };
}
