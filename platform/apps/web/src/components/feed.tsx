import { ArrowUpRight, Bot, ChevronRight, CircleUserRound, Layers } from "lucide-react";
import { Link } from "react-router";
import type { WorkItem } from "../client/types";
import { appName, sentence, relative } from "../lib/format";
import { useShell } from "../lib/shell-context";
import { destinationFor } from "../lib/links";

export const actorName = (w: WorkItem) =>
  w.actor.name || (w.actor.kind === "agent" ? "Agent" : w.actor.kind === "user" ? "Member" : "System");

export function FeedRow({ w, open }: { w: WorkItem; open?: (w: WorkItem) => void }) {
  const { setup } = useShell();
  const Icon = w.actor.kind === "agent" ? Bot : w.actor.kind === "user" ? CircleUserRound : Layers;
  const target = w.subject && !open ? destinationFor(w.subject, setup?.issuer) : null;
  const content = <>
    <span className="activity-avatar"><Icon size={17}/></span>
    <span className="activity-text">
      <strong>{sentence(w.type)}{w.title && " · " + w.title}</strong>
      <small>{appName(w.app)} · {actorName(w)}</small>
    </span>
    <time dateTime={w.time} title={new Date(w.time).toLocaleString()}>{relative(w.time)}</time>
    {open ? <ChevronRight size={15} aria-hidden/> : target && target.kind !== "invalid" && <ArrowUpRight size={15} aria-hidden/>}
  </>;
  if (open) return <button className="activity-row" type="button" onClick={() => open(w)}>{content}</button>;
  if (target?.kind === "app") return <Link className="activity-row" to={target.path}>{content}</Link>;
  if (target?.kind === "product") return <a className="activity-row" href={target.href}>{content}</a>;
  return <Link className="activity-row" to={"/work?work=" + encodeURIComponent(w.id)}>{content}</Link>;
}
