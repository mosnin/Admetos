// Files lives in the signed-in Admetos shell. "drive" remains the established
// service, manifest, scope and URN namespace for existing apps and links.
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import type { DriveAt } from "../client/port";
import type { DriveItem, DriveSpaceChoice } from "../client/types";
import { PageHead, type MenuItem } from "../components/data";
import { Button } from "../components/ui";
import { ResourceScope, useResource } from "../lib/data";
import { useShell } from "../shell";
import { ActivitySheet, driveKey, focusRow, EndEditLinksSheet, mayAllowEditLinks, ShareSheet, spaceFrom } from "./files/actions";
import { Options, type View } from "./files/browser";
import { AdvancedSearch, QueryChips } from "./files/find";
import { useDisplay } from "./files/display";
import { useCommands, CommandDialogs } from "./files/commands";
import type { Draft } from "./files/draft";
import { Directory } from "./files/directory";
import { ConnectedApps, useFilePicker } from "./files/picker";
import {DataRules} from "./files/delivery";
import {OfferHandoff,ExitBoard} from "./files/handoff";
import {SecurityReview} from "./files/security";
import { Inbox, SharingPolicy } from "./files/inbox";
import { Navigation, NavigationToggle } from "./files/navigation";
import { Organizer, useOrganization, OrganizationDialogs } from "./files/organization";
import { Inspector } from "./files/inspector";
import { SymbolIcon } from "./files/symbol";
import { useIntake } from "./files/intake";
import { useDrafts } from "./files/working-drafts";
import { useUploads } from "../components/file-transfers";
import { Viewer } from "./files/viewer";
import "./files/files.css";
import "./files/workspace.css";

export {
  activityLine,
  activityParts,
  driveKey,
  fileSubject,
  finishEdit,
  freshFolderName,
  matchPeople,
  mayAllowEditLinks,
  moveFrom,
  recentFirst,
  shareLabel,
  spaceFrom,
  spaceOptions,
  validName,
  withRecent,
} from "./files/actions";

import { OfflineHost, OfflineBanner } from "./files/offline";
import { PreviewSession } from "./files/guide";
const StructuredEditor=lazy(()=>import("./files/structured-editor"));
const Editor = lazy(() => import("./files/editor").then((m) => ({ default: m.Editor })));
const tabs = [
  ["home", "My files"],
  ["recent", "Recent"],
  ["starred", "Starred"],
  ["shared", "Shared with me"],
  ["apps", "Apps"],
  ["trash", "Trash"],
] as const;
const reserved = ["scenario", "pick", "request", "origin", "app", "workspace", "rules", "multiple", "suggest","handoff"];
export interface Destination {
  inbox?: boolean;
  overview?: boolean;
  collection?: string;
  view?: View;
  folder?: string;
  space?: DriveSpaceChoice;
  appTrash?: boolean;
  searchFolder?: boolean;
}
export function listingAt(params: URLSearchParams, personal: boolean): { at: DriveAt; view: View; space: DriveSpaceChoice } {
  const raw = params.get("view");
  const space = spaceFrom(params.get("space"), personal);
  const query = params.get("q")?.trim().slice(0, 200);
  const folder = params.get("folder") || undefined;
  const view = query
    ? "search"
    : raw === "collection"
      ? "collection"
      : raw === "storage"
        ? raw
        : (tabs.find(([key]) => key === raw)?.[0] ?? "home");
  const own = space === "workspace" ? {} : { space };
  const at: DriveAt =
    view === "trash"
      ? params.get("space") === "apps"
        ? { trash: true, view: "apps" }
        : { trash: true, ...own }
      : view === "home"
        ? folder
          ? { folder }
          : own
        : { view, ...(view === "collection" ? { collection: params.get("collection") ?? "" } : {}), ...(query ? { query } : {}) };
  return { view, at, space };
}

function FileSearch({ value, onSearch }: { value: string; onSearch: (q: string) => void }) {
  const ids = value.match(/(?:^|\s)(?:within:fld_|(?:from|to):usr_)[a-zA-Z0-9]{1,64}(?=\s|$)/g) ?? [];
  const display = ids.reduce((v, id) => v.replace(id, ""), value).trim();
  const [text, setText] = useState(display);
  const full = [text.trim(), ...ids.map((id) => id.trim())].filter(Boolean).join(" ");
  const [advanced, showAdvanced] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const search = useRef(onSearch);
  search.current = onSearch;
  useEffect(() => {
    setText(display);
  }, [value]);
  useEffect(() => {
    if (text.trim() === display) return;
    const timer = setTimeout(() => search.current(full), 240);
    return () => clearTimeout(timer);
  }, [text, value]);
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented || document.querySelector("dialog[open]")) return;
      if ((e.target as Element).closest("input:not([type=checkbox]),select,textarea,[contenteditable=true]")) return;
      e.preventDefault();
      input.current?.focus();
      input.current?.select();
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, []);
  return (
    <>
      <form
        role="search"
        className="files-search"
        onSubmit={(e) => {
          e.preventDefault();
          onSearch(full);
        }}
      >
        <SymbolIcon name="search" size={20} />
        <input
          type="search"
          aria-label="Search in Files"
          placeholder="Search in Files"
          ref={input}
          value={text}
          maxLength={Math.max(1, 200 - (full.length - text.trim().length))}
          autoComplete="off"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              setText("");
              onSearch("");
            }
          }}
        />
        {text ? (
          <button
            type="button"
            className="files-glyph"
            aria-label="Clear search"
            onClick={() => {
              setText("");
              onSearch("");
              input.current?.focus();
            }}
          >
            ×
          </button>
        ) : (
          <kbd aria-hidden>/</kbd>
        )}
        <button
          type="button"
          aria-label="Advanced search"
          aria-haspopup="dialog"
          className="files-open-advanced"
          onClick={() => showAdvanced(true)}
        >
          <SymbolIcon name="filters" size={18} />
          <span>Filters</span>
        </button>
      </form>
      {advanced && (
        <AdvancedSearch
          value={full}
          close={() => showAdvanced(false)}
          apply={(q) => {
            setText(q);
            onSearch(q);
            showAdvanced(false);
          }}
        />
      )}
    </>
  );
}

export function DrivePage() {
  const { viewer } = useShell();
  const [query]=useSearchParams();
  const requested=query.get("workspace");
  if(viewer&&requested&&requested!==viewer.workspace.id&&/^[a-zA-Z0-9_-]{1,128}$/.test(requested)){
    const target=viewer.workspaces.find(w=>w.id===requested);
    const resume="/files?"+query.toString();
    return <div className="panel-scroll files-panel">
     <PageHead title="Files" crumb="Files" sub={viewer.workspace.name}/>
     <div className="files-access-blocked">
       <div className="files-form-stack">
         <h2>Open in {target?.name??"another workspace"}</h2>
         <p>You’re signed in to {viewer.workspace.name}. This link points to a different Admetos workspace. Switch to the account that has access to continue.</p>
         <a className="files-link" href={"/auth/login?"+new URLSearchParams({org:target?.slug??requested,return_to:resume})}>Choose account and continue</a>
         <a className="files-link" href="/files">Stay in {viewer.workspace.name}</a>
       </div>
     </div>
    </div>;
  }
  // A new person or workspace gets a fresh cache and no prior selections.
  return (
    <ResourceScope key={(viewer?.person.id ?? "") + "/" + (viewer?.workspace.id ?? "")}>
      <PreviewSession><Files /></PreviewSession>
    </ResourceScope>
  );
}

function Files() {
  const { viewer } = useShell();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    if (location.pathname === "/drive") void navigate("/files" + location.search + location.hash, { replace: true });
  }, [location.pathname, location.search, location.hash, navigate]);
  const personal = viewer?.workspace.personal ?? true;
  const workspace = viewer?.workspace.name ?? "My account";
  const manager = mayAllowEditLinks(viewer?.workspace.role);

  const id = /^urn:admetos:drive:file:([a-zA-Z0-9_-]{1,100})$/.exec(params.get("item") ?? "")?.[1];
  const picker = useFilePicker(params, viewer?.workspace.id ?? "");
  const usage = useResource("drive:usage", (c) => c.driveUsage());
  const [tick, setTick] = useState(0);
  const refresh = () => {
    setTick((n) => n + 1);
    usage.reload();
  };
  const commands = useCommands(refresh);
  const org = useOrganization((destination) => go(destination), commands, tick);
  const bare = ![...params.keys()].some((k) => k !== "scenario");
  const effective = new URLSearchParams(params);
  if (bare) {
    const start = org.settings.start;
    if (start === "private" && !personal) effective.set("space", "private");
    else if (start !== "workspace") effective.set("view", start);
  }
  if (!personal && (bare || effective.get("view") === "overview") && org.policy.data?.privateStart !== false) effective.set("space", "private");
  const inInbox = effective.get("view") === "inbox" && !effective.get("q");
  const { at, view, space } = listingAt(effective, personal);
  const overview = effective.get("view") === "overview" && view === "home" && !at.folder && !params.has("pick");
  const queue = useUploads(refresh, commands.setError, usage.data?.maxFileBytes);
  const { uploads, dialog, review, checking } = useIntake(queue, commands.setError);
  const display = useDisplay(commands.setError);
  const [gallery, setGallery] = useState<DriveItem[]>([]);
  const [connected, manageApps] = useState(false);
  const [activity, setActivity] = useState(false);
  const [endLinks, setEndLinks] = useState(false);
  const [structured,editStructured]=useState<DriveItem>();
  const [editor, setEditor] = useState<{ draft: Draft; target: { folder: string | null; space: DriveSpaceChoice } }>();
  const drafts=useDrafts(setEditor,tick);
  const panel = useRef<HTMLDivElement>(null);
  const key = inInbox ? "files:inbox" : (overview ? "overview:" : "") + driveKey(at);
  useEffect(() => {
    commands.edit(null);
    org.inspect(undefined);
    if (panel.current) panel.current.scrollTop = 0;
  }, [key, overview]);
  const previousId = useRef(id);
  useEffect(() => {
    if (!id && previousId.current) focusRow(previousId.current, 5);
    previousId.current = id;
  }, [id]);
  const go = ({ view: next, folder, space: home = space, appTrash, searchFolder, overview: landing, collection, inbox }: Destination) => {
    const p = new URLSearchParams();
    for (const k of reserved) if (params.has(k)) p.set(k, params.get(k)!);
    if (inbox) {
      p.set("view", "inbox");
      org.inbox.reload();
    } else if (landing) p.set("view", "overview");
    else if (next && next !== "home") p.set("view", next);
    else if (!folder && home === "workspace") p.set("view", "home");
    if (next === "shared") org.inbox.reload();
    if (collection) p.set("collection", collection);
    if (folder) p.set("folder", folder);
    if (searchFolder && folder) {
      p.set("q", "within:" + folder);
      requestAnimationFrame(() => panel.current?.querySelector<HTMLInputElement>(".files-search input")?.focus());
    }
    if (appTrash && next === "trash") p.set("space", "apps");
    else if (home !== "workspace" && !personal) p.set("space", home);
    setParams(p);
    commands.setError("");
  };
  const search = (query: string) => {
    const p = new URLSearchParams(effective);
    if (query) p.set("q", query);
    else p.delete("q");
    p.delete("item");
    p.delete("details");
    setParams(p, { replace: true });
  };
  const preview = (d?: DriveItem, details = false, replace = false) => {
    const p = new URLSearchParams(effective);
    p.delete("version");
    p.delete("thread");
    p.delete("time");
    p.delete("language");
    if(d?.moment&&d.versionId){
      p.set("time",String(d.moment.timeMs));
      p.set("language",d.moment.language);
      p.set("version",d.versionId);
    }
    if (d) p.set("item", d.urn);
    else p.delete("item");
    if (details) p.set("details", "1");
    else p.delete("details");
    setParams(p, { replace });
    if (!d && view === "recent") refresh();
  };
  const openIncoming = (id: string) => {
    setGallery([]);
    const p = new URLSearchParams(effective);
    p.set("item", "urn:admetos:drive:file:" + id);
    p.set("details", "1");
    p.delete("version");
    setParams(p);
  };
  const others: MenuItem[] = [
    { label: "Preferences", onSelect: () => org.show("options") },
    { label: "Private drafts", onSelect:drafts.show },
    { label: "File recovery", onSelect:()=>commands.showRestore([]) },
    { label: "Keyboard shortcuts", onSelect: () => org.show("keys") },
    ...(org.manager
      ? [
          {label:"Data protection",onSelect:()=>org.show("dataRules")},
          { label: "Sharing policy", onSelect: () => org.show("policy") },
          ...(!org.personal?[{label:"Member and team departures",onSelect:()=>org.show("exits")}]:[]),
          { label: "Workspace labels", onSelect: () => org.show("manageLabels") },
        ]
      : []),
    { label: "Access review", onSelect: () => org.show("accessReview") },
    { label: "Connected apps", onSelect: () => manageApps(true) },
    { label: "Storage", onSelect: () => go({ view: "storage" }) },
    { label: "Refresh files", onSelect: refresh },
  ];
  if (manager) others.push({ label: "Activity", onSelect: () => setActivity(true) });
  if (manager && usage.data?.editLinks) others.push({ label: "Turn off edit links", separator: true, onSelect: () => setEndLinks(true) });
  return (
    <Organizer.Provider value={org}>
      <OfflineHost refresh={refresh}>
      <div className="panel-scroll files-panel" ref={panel} data-density={org.settings.density}>
        <PageHead
          title="Files"
          crumb="Files"
          sub={workspace}
          actions={
            <Options label="Files settings" items={others}>
              …
            </Options>
          }
        />
        <div className="files-frame" data-rail={org.settings.rail} data-inspect={!!org.details}>
          <Navigation inbox={inInbox} at={at} space={space} view={view} overview={overview} usage={usage.data} />
          <div className="files-page">
            {picker.banner}
            {!picker.choose&&<OfflineBanner/>}
            <div className="files-top">
              <NavigationToggle />
              <FileSearch value={at.query ?? ""} onSearch={search} />
              <button
                type="button"
                className="files-glyph files-refresh"
                aria-label="Refresh"
                title="Refresh"
                onClick={() => {
                  refresh();
                  org.inbox.reload();
                  org.policy.reload();
                  org.reload();
                }}
              >
                <SymbolIcon name="refresh" />
              </button>
            </div>
            {view === "search" && <QueryChips value={at.query ?? ""} apply={search} />}
            {commands.error && (
              <div className="files-warning" role="alert">
                <span>{commands.error}</span>
                <button onClick={() => commands.setError("")} aria-label="Dismiss error">
                  ×
                </button>
              </div>
            )}
            {usage.data?.writesHeld && (
              <p className="files-warning" role="status">
                Uploads beyond the included storage are paused. Check workspace billing to resume them.
              </p>
            )}
            {view === "shared" && <Inbox shared open={openIncoming} />}
            {overview&&!picker.choose&&drafts.notice}
            {inInbox ? (
              <Inbox open={openIncoming} />
            ) : !bare || org.ready ? (
              <Directory
                overview={overview}
                choose={picker.choose}
                chooseFolder={picker.chooseFolder}
                multiple={picker.multi}
                key={key}
                at={at}
                view={view}
                space={space}
                tick={tick}
                go={go}
                commands={commands}
                usage={usage}
                display={display}
                uploads={uploads}
                review={review}
                onOpen={(d, order, details) => {
                  setGallery(order);
                  preview(d, details);
                }}
                onCreate={(draft, target) => setEditor({ draft, target })}
              />
            ) : (
              <p className="files-notice" role="status">
                Opening Files…
              </p>
            )}
          </div>
          {org.details && (
            <Inspector
              d={org.details}
              key={org.details.id}
              onOpen={(item) => {
                if (item.kind === "folder") org.visit({ folder: item.id, space: item.space });
                else {
                  setGallery([item]);
                  preview(item);
                }
              }}
            />
          )}
        </div>
        {connected && <ConnectedApps close={() => manageApps(false)} />}
        {org.panel==="dataRules"&&<DataRules close={()=>org.show(undefined)} refresh={refresh}/>}
        {org.handoff&&<OfferHandoff key={org.handoff} id={org.handoff} close={()=>org.offer(undefined)}/>}
        {org.panel==="exits"&&<ExitBoard close={()=>org.show(undefined)}/>}
        {org.panel==="accessReview"&&<SecurityReview close={()=>org.show(undefined)} changed={refresh}/>}
        {org.panel === "policy" && <SharingPolicy close={() => org.show(undefined)} />}
        <OrganizationDialogs current={at.collection} />
        <CommandDialogs commands={commands} />
        {id && (
          <Viewer
            choose={picker.choose}
            key={id}
            gallery={gallery}
            id={id}
            tick={tick}
            personal={personal}
            review={review}
            initialVersion={params.get("version") ?? undefined}
            details={params.has("details")}
            destination={{
              label: personal ? "My files" : "Only me",
              save: (sources) => {
                const space = personal ? "workspace" : "private";
                uploads.add(sources, { space, folder: null });
                go({ space });
              },
            }}
            onStep={(d) => preview(d, false, true)}
            onClose={() => preview(undefined, false, true)}
            onChange={refresh}
            onShare={commands.setSharing}
            onStructured={editStructured}
            onEdit={(draft) => setEditor({ draft, target: { folder: null, space: personal ? "workspace" : "private" } })}
          />
        )}
        {structured&&<Suspense fallback={null}>
          <StructuredEditor item={structured} personal={personal} review={review}
           resume={draft=>{editStructured(undefined);setEditor({draft,target:{folder:null,space:personal?"workspace":"private"}});}}
           close={()=>editStructured(undefined)}
           saved={item=>{
             editStructured(undefined);
             refresh();
             if(item.id!==structured.id)setGallery([]);
             preview(item,false,!!id);
           }} />
        </Suspense>}
        {editor && (
          <Suspense
            fallback={
              <p className="files-notice" role="status">
                Opening editor…
              </p>
            }
          >
            <Editor
              review={review}
              draft={editor.draft}
              target={editor.target}
              onClose={() => {setEditor(undefined);drafts.reload();usage.reload();if(editor.draft.item)refresh();}}
              onSaved={(item,cleanupFailed) => {
                setEditor(undefined);
                refresh();
                if(cleanupFailed)commands.setError("File saved. A private draft may still be available in Files settings.");
                if (!editor.draft.item) setGallery([]);
                preview(item, false, !!id);
              }}
            />
          </Suspense>
        )}
        {checking && (
          <span role="status" className="sr-only">
            Checking the destination and storage…
          </span>
        )}
        {dialog}
        {picker.confirm}
        {drafts.modal}
        {commands.sharing && (
          <ShareSheet
            item={commands.sharing}
            solo={personal}
            workspace={workspace}
            editLinks={usage.data?.editLinks === true}
            manager={manager}
            onEditLinks={usage.reload}
            onChange={refresh}
            onClose={() => commands.setSharing(undefined)}
          />
        )}
        {activity && <ActivitySheet onClose={() => setActivity(false)} />}
        {endLinks && (
          <EndEditLinksSheet workspace={workspace} count={usage.data?.editLinkCount ?? 0} onDone={refresh} onClose={() => setEndLinks(false)} />
        )}
      </div>
      </OfflineHost>
    </Organizer.Provider>
  );
}
