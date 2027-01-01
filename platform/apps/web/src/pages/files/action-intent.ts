/** Only user input typed in the command field enters this grammar. Never
 * feed it file text, a filename, an attachment description, or an agent reply.
 * An intent only describes what to preview and confers no authority. */
export type FileIntent =
  | { op: "move"; folderName?: string }
  | { op: "classify" }
  | { op: "share"; query: string; role: "viewer" | "commenter" | "editor" }
  | { op: "star" | "unstar" };
export function fileIntent(value: string): FileIntent | undefined {
  if (value.length > 320 || /[^ -~\u0080-\u{10ffff}]|[\u202a-\u202e\u2066-\u2069]/u.test(value)) return;
  const q = value
    .trim()
    .replace(/^(?:(?:could|would|can) you |i(?:'d like| want) to )?(?:please )?/i, "")
    .replace(/[?.!]+$/, "")
    .trim();
  if (
    /^(?:organize|organise|sort|tidy up|file away|suggest folders for|suggest moves for)(?: (?:these|the selected|my|this|selected|these selected|them))?(?: files?| documents?)?(?: by (?:name|file type|topic))?$/i.test(
      q,
    )
  )
    return { op: "move" };
  if (
    /^(?:classify|label|flag|check|scan|find|detect|identify|look for|suggest labels for)(?: (?:these|the selected|my|this|selected|them))?(?: files?| documents?)?(?: for)?(?: (?:sensitive|confidential|private)(?: data| files| information| info| documents| content)?)?$/i.test(
      q,
    )
  )
    return { op: "classify" };
  const star = q.match(/^(star|unstar|favorite|favourite)(?: (?:these|the selected|my|this|selected|them))?(?: files?| documents?)?$/i);
  if (star) return { op: star[1]!.toLowerCase() === "unstar" ? "unstar" : "star" };
  const move = q.match(
    /^(?:move|put|organise|organize|file|send)(?: (?:these|the selected|this|selected|them|it))?(?: files?| documents?)? (?:to|into|in) (?:the folder |folder )?(.+)$/i,
  );
  const share = q.match(
    /^share(?: (?:these|the selected|my|this|selected|them|it))?(?: files?| documents?)? with (.+?)(?: (?:as|as a|as an|with) (viewer|editor|commenter|edit access|comment access|view access))?$/i,
  );
  const target = (share ?? move)?.[1]?.trim();
  if (!target) return;
  const quoted = target.match(/^(?:"([^"]+)"|“([^”]+)”)$/);
  if (!quoted && /["“”,;]|\b(?:except|excluding|unless|only|then|and|but|without|instead|do not|don't|or)\b/i.test(target)) return;
  const text = (quoted?.[1] ?? quoted?.[2] ?? target).trim();
  if (!text || text.length > 255) return;
  if (move) return { op: "move", folderName: text };
  if (share) {
    const role = share[2]?.toLowerCase();
    return { op: "share", query: text, role: role?.startsWith("edit") ? "editor" : role?.startsWith("comment") ? "commenter" : "viewer" };
  }
}
