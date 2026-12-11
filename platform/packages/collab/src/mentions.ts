// The mention grammar, with no dependencies, so a browser can draw and write mentions without the service.
/** `@[Name](id)`: the mention token Operate and the other products already use. */
const MENTION = /@\[([^\]\n]{1,100})\]\(([A-Za-z0-9_:.-]{1,128})\)/g;
export function parseMentions(body: string): string[] {
  const ids = new Set<string>();
  for (const m of body.matchAll(MENTION)) ids.add(m[2]!);
  return [...ids];
}
/** A body as text runs and mentions, in order, for a renderer that draws a mention as a name. */
export function splitMentions(body: string): ({ text: string } | { name: string; id: string })[] {
  const out: ({ text: string } | { name: string; id: string })[] = [];
  let last = 0;
  for (const m of body.matchAll(MENTION)) {
    if (m.index > last) out.push({ text: body.slice(last, m.index) });
    out.push({ name: m[1]!, id: m[2]! });
    last = m.index + m[0].length;
  }
  if (last < body.length) out.push({ text: body.slice(last) });
  return out;
}
export function mentionToken(name: string, id: string): string {
  return `@[${name.replace(/[\]\n]/g, " ").slice(0, 100)}](${id})`;
}
