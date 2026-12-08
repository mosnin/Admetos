// Screen: a person asks "where is the file my agent made?". Primary: open the file.
// Behind a disclosure: each product's files fold under its own group.
// Adapted from yoji (Apache-2.0): grouped list, one group per product.
import type { DriveItem } from "../client/types";
import { Bot, Code, Document, Folder, Gauge, type Icon } from "../components/icons";
import { Load } from "../components/load";
import { Avatar, EmptyState, Group, Row, ViewHeader } from "../components/ui";
import { useResource } from "../lib/data";
import { appName, bytes, short } from "../lib/format";
import { destinationFor } from "../lib/links";
import { useShell } from "../shell";

const KIND_ICON: Record<DriveItem["kind"], Icon> = { folder: Folder, document: Document, image: Document, data: Gauge, code: Code, other: Document };

export function groupByApp(items: DriveItem[]): [string, DriveItem[]][] {
  const out = new Map<string, DriveItem[]>();
  for (const d of [...items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) out.set(d.app, [...(out.get(d.app) ?? []), d]);
  return [...out];
}

export function DrivePage() {
  const { openNav } = useShell();
  const drive = useResource("drive", (c) => c.drive());
  return (
    <>
      <ViewHeader title="Drive" sub="Files from every product, in one place" onMenu={openNav} />
      <div className="panel-scroll">
        <Load r={drive} rows={6}>
          {(items) =>
            items.length ? (
              <div className="tl">
                {groupByApp(items).map(([app, rows]) => (
                  <Group key={app} title={appName(app)} count={rows.length}>
                    {rows.map((d) => {
                      const I = KIND_ICON[d.kind];
                      const dest = destinationFor(d.urn);
                      return (
                        <Row
                          key={d.id}
                          href={dest.kind === "app" ? dest.path : dest.kind === "product" ? dest.href : undefined}
                          lead={<I size={16} className="text-muted-foreground" />}
                          title={d.name}
                          sub={
                            <span className="inline-flex items-center gap-1.5">
                              {d.by.kind === "user" && d.by.name ? <Avatar name={d.by.name} size={14} /> : <Bot size={12} />}
                              {d.by.name ?? (d.by.kind === "agent" ? "An agent" : d.by.kind === "app" ? appName(d.app) : "A teammate")}
                            </span>
                          }
                          end={
                            <>
                              <span className="t-meta tabular w-16 text-right text-faint max-sm:hidden">{bytes(d.sizeBytes)}</span>
                              <span className="t-meta tabular w-10 text-right text-faint">{short(d.updatedAt)}</span>
                            </>
                          }
                        />
                      );
                    })}
                  </Group>
                ))}
              </div>
            ) : (
              <EmptyState title="No files yet" line="What you and your agents make in any product lands here, kept by Admetos Drive." />
            )
          }
        </Load>
      </div>
    </>
  );
}
