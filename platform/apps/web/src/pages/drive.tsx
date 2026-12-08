// Screen: a person asks "where is the file my agent made?". Primary: open the file.
// Files from every product sit in one table (kind tabs, search, product and author filters); a folder
// opens in place with a way back, and each file opens a sheet (deep linked by ?item=<urn>).
import { useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import type { DriveItem } from "../client/types";
import { BrandLogo } from "../components/brand-logo";
import { Bot, ChevronLeft, Code, Document, Drive as DriveIcon, Folder, Gauge, type Icon, Person } from "../components/icons";
import { type Column, DataTable, Facts, FilterMenu, PageHead, RowMenu, SearchField, Section, StatTile, TableFoot, TickMeter, Tabs, useListing } from "../components/kit";
import { LiveNumber } from "../components/live-number";
import { Load } from "../components/load";
import { Avatar, EmptyLine, EmptyState, Sheet } from "../components/ui";
import { useResource } from "../lib/data";
import { Orb } from "../components/agent";
import { appName, bytes, now, stamp } from "../lib/format";
import { useShell } from "../shell";

const KIND_ICON: Record<DriveItem["kind"], Icon> = { folder: Folder, document: Document, image: Document, data: Gauge, code: Code, other: Document };
const KIND_WORD: Record<DriveItem["kind"], string> = { folder: "Folder", document: "Document", image: "Image", data: "Data", code: "Code", other: "File" };
const WEEK = 7 * 86_400_000;

export function groupByApp(items: DriveItem[]): [string, DriveItem[]][] {
  const out = new Map<string, DriveItem[]>();
  for (const d of [...items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) out.set(d.app, [...(out.get(d.app) ?? []), d]);
  return [...out];
}

const authorOf = (d: DriveItem) => d.by.name ?? (d.by.kind === "agent" ? "An agent" : d.by.kind === "app" ? appName(d.app) : "A teammate");

/** The line under the title: how much, from where, and what arrived this week. */
export function driveSummary(items: DriveItem[]): string {
  const files = items.filter((d) => d.kind !== "folder");
  if (!items.length) return "Nothing here yet";
  const apps = new Set(items.map((d) => d.app)).size;
  const size = files.reduce((n, d) => n + (d.sizeBytes ?? 0), 0);
  const fresh = files.filter((d) => Date.parse(d.updatedAt) >= now() - WEEK).length;
  return [`${files.length} ${files.length === 1 ? "file" : "files"} from ${apps} ${apps === 1 ? "product" : "products"}`, bytes(size) || null, fresh ? `${fresh} changed this week` : null].filter(Boolean).join(" · ");
}

export function DrivePage() {
  const { viewer } = useShell();
  const [params, setParams] = useSearchParams();
  const folder = params.get("folder") ?? undefined;
  const root = useResource("drive", (c) => c.drive());
  const inside = useResource(folder ? `drive:${folder}` : "drive", (c) => (folder ? c.drive(folder) : c.drive()));
  const r = folder ? inside : root;
  const folderName = folder && root.status === "ready" ? (root.data.find((d) => d.id === folder)?.name ?? "Folder") : folder ? "Folder" : null;
  return (
    <div className="panel-scroll">
      <div className="page">
        <PageHead
          crumb="Drive"
          back={
            folder ? (
              <a
                href="/drive"
                onClick={(e) => {
                  e.preventDefault();
                  setParams({});
                }}
              >
                <ChevronLeft size={14} />
                Drive
              </a>
            ) : undefined
          }
          title={folderName ?? "Drive"}
          sub={r.status === "ready" && r.data.length ? driveSummary(r.data) : " "}
        />
        <Load r={r} rows={8}>
          {(items) =>
            items.length ? (
              <>
                {folder ? null : <Kpis items={items} solo={viewer?.workspace.personal ?? true} />}
                <Files items={items} inFolder={folderName} onFolder={(id) => setParams({ folder: id })} />
              </>
            ) : folder ? (
              <EmptyState title="This folder is empty" line="Files an agent or a product puts here show up as they arrive." />
            ) : (
              <EmptyState title="No files yet" line="What you and your agents make in any product lands here, kept by Admetos Drive." />
            )
          }
        </Load>
      </div>
    </div>
  );
}

function Kpis({ items, solo }: { items: DriveItem[]; solo: boolean }) {
  const files = items.filter((d) => d.kind !== "folder");
  const size = files.reduce((n, d) => n + (d.sizeBytes ?? 0), 0);
  const biggest = [...files].sort((a, b) => (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0))[0];
  const week = files.filter((d) => Date.parse(d.updatedAt) >= now() - WEEK);
  const byAgents = files.filter((d) => d.by.kind === "agent").length;
  const people = files.filter((d) => d.by.kind === "user").length;
  return (
    <div className="kpis">
      <StatTile icon={DriveIcon} label="Files" value={<LiveNumber value={files.length} />} foot={`${items.length - files.length} ${items.length - files.length === 1 ? "folder" : "folders"} at the top`} />
      <StatTile icon={Gauge} label="Space used" value={bytes(size) || "0 B"} foot={biggest ? `Largest: ${biggest.name}` : "Nothing stored"} />
      <StatTile icon={Document} label="Changed this week" value={<LiveNumber value={week.length} />} foot={week.length ? `Newest: ${[...week].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]!.name}` : "Nothing new"} />
      <StatTile
        icon={Bot}
        label="Made by agents"
        value={files.length ? <LiveNumber value={byAgents / files.length} format={{ style: "percent" }} /> : "None"}
        meter={files.length ? <TickMeter value={byAgents} max={files.length} label={`${byAgents} of ${files.length} made by agents`} tone="accent" /> : null}
        foot={`${byAgents} by agents, ${people} by ${solo ? "you" : "people"}`}
      />
    </div>
  );
}

type Tab = "all" | "document" | "data" | "image" | "code" | "folder";
const TABS: Record<Tab, (d: DriveItem) => boolean> = {
  all: () => true,
  document: (d) => d.kind === "document",
  data: (d) => d.kind === "data",
  image: (d) => d.kind === "image",
  code: (d) => d.kind === "code",
  folder: (d) => d.kind === "folder",
};
const TAB_LABEL: Record<Tab, string> = { all: "All", document: "Documents", data: "Data", image: "Images", code: "Code", folder: "Folders" };

function Files({ items, inFolder, onFolder }: { items: DriveItem[]; inFolder: string | null; onFolder: (id: string) => void }) {
  const [params, setParams] = useSearchParams();
  const [app, setApp] = useState("any");
  const [who, setWho] = useState<"any" | DriveItem["by"]["kind"]>("any");
  const sorted = useMemo(() => [...items].sort((a, b) => (a.kind === "folder") !== (b.kind === "folder") ? (a.kind === "folder" ? -1 : 1) : b.updatedAt.localeCompare(a.updatedAt)), [items]);
  const apps = useMemo(() => [...new Set(items.map((d) => d.app))].sort((a, b) => appName(a).localeCompare(appName(b))), [items]);
  const narrowed = useMemo(() => sorted.filter((d) => (app === "any" || d.app === app) && (who === "any" || d.by.kind === who)), [sorted, app, who]);
  const l = useListing(narrowed, { tabs: TABS, initial: "all" as Tab, text: (d) => `${d.name} ${appName(d.app)} ${authorOf(d)}`, size: 12 });
  const item = params.get("item");
  const open = item ? (items.find((d) => d.urn === item) ?? null) : null;
  const show = (d: DriveItem) => (d.kind === "folder" ? onFolder(d.id) : setParams((p) => (p.set("item", d.urn), p)));
  const close = () => setParams((p) => (p.delete("item"), p), { replace: true });
  const columns: Column<DriveItem>[] = [
    {
      key: "name",
      header: "Name",
      width: "40%",
      phone: "title",
      cell: (d) => {
        const I = KIND_ICON[d.kind];
        return (
          <button type="button" className="cell-link w-full text-left" onClick={() => show(d)}>
            <span className="file-tile rounded-lg" data-kind={d.kind}>
              <I size={16} />
            </span>
            <span className="min-w-0">
              <span className="cell-t">{d.name}</span>
              <span className="cell-s">
                {KIND_WORD[d.kind]} · {appName(d.app)}
              </span>
            </span>
          </button>
        );
      },
    },
    { key: "by", header: "Added by", width: "20%", phone: "meta", cell: (d) => <Author d={d} /> },
    {
      key: "app",
      header: "Product",
      width: "14%",
      hide: "lg",
      cell: (d) => (
        <span className="inline-flex max-w-full min-w-0 items-center gap-2">
          <BrandLogo brand={d.app} size={20} />
          <span className="truncate">{appName(d.app)}</span>
        </span>
      ),
    },
    { key: "size", header: "Size", width: "10%", align: "end", hide: "md", cell: (d) => (d.kind === "folder" ? <span className="text-faint">Folder</span> : <span className="text-muted-foreground">{bytes(d.sizeBytes) || "Empty"}</span>) },
    { key: "changed", header: "Changed", width: "12%", phone: "meta-end", cell: (d) => <span className="tabular whitespace-nowrap text-muted-foreground">{stamp(d.updatedAt)}</span> },
    {
      key: "menu",
      header: <span className="sr-only">Actions</span>,
      width: "44px",
      phone: "menu",
      cell: (d) => (
        <RowMenu
          label={`Actions for ${d.name}`}
          items={[
            { label: d.kind === "folder" ? "Open folder" : "Details", onSelect: () => show(d) },
            { label: "Copy link", onSelect: () => void navigator.clipboard?.writeText(`${location.origin}/drive?item=${encodeURIComponent(d.urn)}`) },
          ]}
        />
      ),
    },
  ];
  const filtered = app !== "any" || who !== "any";
  return (
    <Section title={inFolder ? "In this folder" : "Every file"} meta={`Folders first, then newest · showing ${l.shown.length} of ${l.rows.length}`} flush>
      <div className="tbar">
        <Tabs label="Files by kind" value={l.tab} onChange={l.setTab} options={(Object.keys(TABS) as Tab[]).map((t) => ({ value: t, label: TAB_LABEL[t], count: l.count(t) }))} />
        <div className="tbar-r">
          <SearchField label="Search files" value={l.q} onChange={l.setQ} className="w-56 max-md:w-full" />
          <FilterMenu
            label="Product"
            value={app}
            options={[{ value: "any", label: "Every product" }, ...apps.map((a) => ({ value: a, label: appName(a) }))]}
            onChange={(v) => {
              setApp(v);
              l.reset();
            }}
          />
          <FilterMenu
            label="Added by"
            value={who}
            options={[
              { value: "any", label: "Anyone" },
              { value: "agent", label: "Agents" },
              { value: "user", label: "People" },
              { value: "app", label: "Products" },
            ]}
            onChange={(v) => {
              setWho(v);
              l.reset();
            }}
          />
        </div>
      </div>
      {l.shown.length ? <DataTable label="Files" columns={columns} rows={l.shown} rowKey={(d) => d.id} rowState={(d) => d.kind} /> : <EmptyLine>{l.q ? `No file matches “${l.q}”.` : filtered ? "No file here with these filters." : `No ${TAB_LABEL[l.tab].toLowerCase()} here.`}</EmptyLine>}
      <TableFoot shown={l.shown.length} total={l.rows.length} note={bytes(l.rows.reduce((n, d) => n + (d.sizeBytes ?? 0), 0)) || undefined} page={l.page} pages={l.pages} onPage={l.setPage} />
      <Sheet open={open !== null} onClose={close} title={open?.name ?? "File"}>
        {open ? (
          <Facts
            rows={[
              ["Kind", KIND_WORD[open.kind]],
              ["Size", bytes(open.sizeBytes) || "Empty"],
              [
                "Product",
                <span key="p" className="inline-flex items-center gap-2">
                  <BrandLogo brand={open.app} size={20} />
                  {appName(open.app)}
                </span>,
              ],
              ["Added by", <Author key="a" d={open} />],
              ["Changed", stamp(open.updatedAt)],
              ["Record", <code key="u" className="t-meta text-muted-foreground">{open.urn}</code>],
            ]}
          />
        ) : null}
      </Sheet>
    </Section>
  );
}

function Author({ d }: { d: DriveItem }) {
  const agents = useResource("agents", (c) => c.agents());
  const agent = d.by.kind === "agent" && agents.status === "ready" ? agents.data.find((a) => a.name === d.by.name) : undefined;
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-2">
      {d.by.kind === "user" ? (
        d.by.name ? (
          <Avatar name={d.by.name} size={20} />
        ) : (
          <span className="feed-bot rounded-full !size-5">
            <Person size={12} />
          </span>
        )
      ) : agent ? (
        <Orb agent={agent} size={20} />
      ) : d.by.kind === "agent" ? (
        <span className="feed-bot rounded-full !size-5">
          <Bot size={12} />
        </span>
      ) : (
        <BrandLogo brand={d.app} size={20} />
      )}
      <span className={`truncate ${d.by.name ? "" : "text-muted-foreground"}`}>{authorOf(d)}</span>
    </span>
  );
}
