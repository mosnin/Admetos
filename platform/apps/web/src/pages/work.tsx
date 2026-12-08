// Screen: a person asks "what happened across my products, and who did it?". Primary: open the record.
// Behind a disclosure: older days fold; the trace id is in the row's title for whoever needs it.
// Adapted from yoji (Apache-2.0): grouped list, one group per day.
import { useState } from "react";
import type { WorkFilter } from "../client/port";
import type { WorkItem } from "../client/types";
import { Bot, Globe } from "../components/icons";
import { Load } from "../components/load";
import { Avatar, EmptyState, Group, Row, Segmented, ViewHeader } from "../components/ui";
import { useResource } from "../lib/data";
import { appName, sentence, short } from "../lib/format";
import { destinationFor } from "../lib/links";
import { useShell } from "../shell";

export function dayOf(iso: string, now: number = Date.now()): string {
  const d = new Date(iso);
  const today = new Date(now);
  const start = (x: Date) => Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate());
  const days = Math.round((start(today) - start(d)) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  return d.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" });
}

export function groupByDay(items: WorkItem[], now?: number): [string, WorkItem[]][] {
  const out = new Map<string, WorkItem[]>();
  for (const w of items) {
    const k = dayOf(w.time, now);
    out.set(k, [...(out.get(k) ?? []), w]);
  }
  return [...out];
}

export function WorkRow({ w }: { w: WorkItem }) {
  const who = w.actor.name ?? (w.actor.kind === "system" ? appName(w.app) : "Someone");
  const dest = w.subject ? destinationFor(w.subject) : null;
    // Activity never carries the actor's id (events spec), so an agent gets the bot glyph, not an orb seeded by a guess.
  const lead = w.actor.kind === "agent" ? <Bot size={16} className="text-muted-foreground" /> : w.actor.kind === "user" ? <Avatar name={who} /> : <Globe size={16} className="text-faint" />;
  return (
    <Row
      href={dest?.kind === "app" ? dest.path : dest?.kind === "product" ? dest.href : undefined}
      lead={lead}
      title={
        <>
          {who} <span className="text-muted-foreground">{sentence(w.type)}</span>
          {w.title ? <> {w.title}</> : null}
        </>
      }
      sub={appName(w.app)}
      end={<span className="t-meta tabular text-faint" title={w.traceId ? `Trace ${w.traceId}` : undefined}>{short(w.time)}</span>}
    />
  );
}

export function WorkPage() {
  const { openNav } = useShell();
  const [filter, setFilter] = useState<WorkFilter>("everything");
  const work = useResource(`work:${filter}`, (c) => c.work(filter));
  return (
    <>
      <ViewHeader
        title="Work"
        sub="Across your products"
        onMenu={openNav}
        actions={<Segmented label="Show" value={filter} onChange={setFilter} options={[{ value: "everything", label: "Everything" }, { value: "mine", label: "Mine" }, { value: "agents", label: "Agents" }]} />}
      />
      <div className="panel-scroll">
        <Load r={work} rows={8}>
          {(page) =>
            page.items.length ? (
              <div className="tl">
                {groupByDay(page.items).map(([day, rows], i) => (
                  <Group key={day} title={day} count={rows.length} defaultOpen={i < 2}>
                    {rows.map((w) => (
                      <WorkRow key={w.id} w={w} />
                    ))}
                  </Group>
                ))}
              </div>
            ) : (
              <EmptyState title={filter === "everything" ? "No work yet" : "Nothing here yet"} line={filter === "everything" ? "What your products and agents do shows up here as it happens." : undefined} />
            )
          }
        </Load>
      </div>
    </>
  );
}
