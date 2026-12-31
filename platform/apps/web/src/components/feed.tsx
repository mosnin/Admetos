import { ArrowUpRight, Bot, CircleUserRound, Layers } from "lucide-react";
import { Link } from "react-router";
import type { WorkItem } from "../client/types";
import { appName, sentence, relative } from "../lib/format";
import { destinationFor, parseUrn } from "../lib/links";

export const actorName = (w: WorkItem) =>
  w.actor.name || (w.actor.kind === "agent" ? "Agent" : w.actor.kind === "user" ? "Member" : "System");

export function FeedRow({ w }: { w: WorkItem }) {
  const Icon = w.actor.kind === "agent" ? Bot : w.actor.kind === "user" ? CircleUserRound : Layers;
  const target = w.subject ? destinationFor(w.subject) : null;
  const record = w.subject && parseUrn(w.subject);
  const content = <>
    <span className="activity-avatar"><Icon size={17}/></span>
    <span className="activity-text">
      <strong>{sentence(w.type)}{w.title && " · " + w.title}</strong>
      <small>{appName(w.app)} · {actorName(w)}</small>
    </span>
    <time dateTime={w.time} title={new Date(w.time).toLocaleString()}>{relative(w.time)}</time>
    {target && target.kind !== "invalid" && <ArrowUpRight size={15} aria-hidden/>}
  </>;
  if (record && record.app === "drive" && record.kind === "folder") {
    return <Link className="activity-row" to={"/drive?folder=" + encodeURIComponent(record.id)}>{content}</Link>;
  }
  if (target?.kind === "app") return <Link className="activity-row" to={target.path}>{content}</Link>;
  if (target?.kind === "product") return <a className="activity-row" href={target.href}>{content}</a>;
  return <div className="activity-row">{content}</div>;
}
