// One line of activity, the same on Home and in Work: who, what they did, to which record, where and when.
// Activity names its actor but carries no id (events spec): an agent is found by name among the viewer's
// agents so its orb is its real one; one that cannot be found gets the bot glyph, never a guessed orb.
import type { Agent, WorkItem } from "../client/types";
import { appName, sentence, short } from "../lib/format";
import { destinationFor } from "../lib/links";
import { Orb } from "./agent";
import { BrandLogo } from "./brand-logo";
import { Bot } from "@orbit/core/icons";
import { Avatar } from "./ui";

export const actorName = (w: WorkItem) => w.actor.name ?? (w.actor.kind === "system" ? appName(w.app) : "Someone");

export function FeedRow({ w, byName }: { w: WorkItem; byName: Map<string, Agent> }) {
  const who = actorName(w);
  const agent = w.actor.kind === "agent" ? byName.get(who) : undefined;
  const dest = w.subject ? destinationFor(w.subject) : null;
  const href = dest?.kind === "app" ? import.meta.env.BASE_URL.replace(/\/$/, "") + dest.path : dest?.kind === "product" ? dest.href : undefined;
  const when = short(w.time) === "now" ? "just now" : `${short(w.time)} ago`;
  const body = (
    <>
      {w.actor.kind === "user" ? (
        <Avatar actor={{ type: "user", name: who }} size={24} />
      ) : agent ? (
        <Orb agent={agent} size={24} />
      ) : w.actor.kind === "agent" ? (
        <span className="feed-bot rounded-full">
          <Bot size={14} />
        </span>
      ) : (
        <BrandLogo brand={w.app} size={24} />
      )}
      <span className="min-w-0 flex-1">
        <span className="feed-t">
          <b>{who}</b> {sentence(w.type)}
          {w.title ? <> {w.title}</> : null}
        </span>
        <span className="cell-s" title={w.traceId ? `Trace ${w.traceId}` : undefined}>
          {appName(w.app)} · {when}
        </span>
      </span>
      <BrandLogo brand={w.app} size={18} className="max-sm:hidden" />
    </>
  );
  return (
    <li>
      {href ? (
        <a href={href} className="feed-r feed-a rounded-lg">
          {body}
        </a>
      ) : (
        <span className="feed-r">{body}</span>
      )}
    </li>
  );
}
