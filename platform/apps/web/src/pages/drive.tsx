// Files lives in the signed-in Admetos shell. "drive" remains the established
// service, manifest, scope and URN namespace for existing apps and links.

import { deferredView } from "./files/deferred";
import { lazy, Suspense, useEffect, useState, useRef } from "react";
import { useShell } from "../shell";
import { useSearchParams, useLocation, useNavigate } from "react-router";
import { useFilesTab, ClosedWorkspace, WorkspaceMismatch } from "./files/workspaces";
import { PageHead, type MenuItem } from "../components/data";
import { ResourceScope, useResource } from "../lib/data";
import { PreviewSession } from "./files/guide";
import { mayAllowEditLinks } from "./files/actions/people";
import { useFilePicker, ConnectedApps } from "./files/picker";
import { useCommands } from "./files/actions/use-commands";
import { useOrganization, Organizer } from "./files/organizer";
import { listingAt } from "./files/browser/route";
import { useUploads } from "../components/file-transfers";
import { useIntake } from "./files/intake";
import { useDisplay } from "./files/display";
import type { DriveItem, DriveSpaceChoice } from "../client/types";
import type { Draft } from "./files/draft";
import { useDrafts } from "./files/working-drafts";
import { driveKey } from "./files/actions/locations";
import { focusRow } from "./files/actions/naming";
import type { Destination } from "./files/browser/model";
import { sourceKeys, positionQuery } from "./files/citation";
import { OfflineHost, OfflineBanner } from "./files/offline";
import { SymbolIcon } from "./files/symbol";
import { Options } from "./files/browser/filters";
import { Navigation, NavigationToggle } from "./files/navigation";
import { FileSearch } from "./files/search-box";
import { QueryChips } from "./files/find";
import { LabelChecks } from "./files/label-checks";
import { Directory } from "./files/directory";
import { RecognitionSettings } from "./files/inspection";
import { DataRules } from "./files/delivery";
import { SecurityReview } from "./files/security";
import { OrganizationDialogs } from "./files/organization";
import { CommandDialogs } from "./files/commands";
import { Modal, Button } from "../components/ui";
import { LinkedItems, LinkRecord } from "./files/linked";
import { ActivitySheet } from "./files/actions/history";

import "./files/files.css";
import "./files/workspace.css";

export type { Destination } from "./files/browser/model";
export { listingAt } from "./files/browser/route";
export { activityLine, activityParts } from "./files/actions/history";
export { driveKey, moveFrom, recentFirst, spaceFrom, spaceOptions, withRecent } from "./files/actions/locations";
export { fileSubject } from "./files/actions/thread";
export { finishEdit, freshFolderName, validName } from "./files/actions/naming";
export { matchPeople, shareLabel } from "./files/actions/people";
export { mayAllowEditLinks } from "./files/actions/people";

const Viewer = deferredView("file preview", () => import("./files/viewer").then((m) => m.Viewer), (props) => props.onClose());
const Inspector = deferredView("file details", () => import("./files/inspector").then((m) => m.Inspector));
const Inbox = deferredView("inbox", () => import("./files/inbox").then((m) => m.Inbox));
const SharingPolicy = deferredView("sharing policy", () => import("./files/inbox").then((m) => m.SharingPolicy), (props) => props.close());
const ShareSheet = deferredView("sharing settings", () => import("./files/actions/share-sheet").then((m) => m.ShareSheet), (props) => props.onClose());
const EndEditLinksSheet = deferredView("edit links", () => import("./files/actions/share-sheet").then((m) => m.EndEditLinksSheet), (props) => props.onClose());
const OfferHandoff = deferredView("handoff", () => import("./files/handoff").then((m) => m.OfferHandoff), (props) => props.close());
const ExitBoard = deferredView("account transfers", () => import("./files/handoff").then((m) => m.ExitBoard), (props) => props.close());

const StructuredEditor=lazy(()=>import("./files/structured-editor"));

const MarkupEditor=lazy(()=>import("./files/pdf-editor"));

const Editor = lazy(() => import("./files/editor").then((m) => ({ default: m.Editor })));

const reserved = ["scenario", "pick", "request", "origin", "app", "workspace", "rules", "multiple", "suggest","handoff"];

const TeamMove = lazy(() => import("./files/team-move"));

const ProductRequest = lazy(() => import("./files/products"));

export function DrivePage() {
  const { viewer } = useShell();
  const [query]=useSearchParams();
  const requested=query.get("workspace");
  const status = useFilesTab(viewer);
  // Keep the browser, menus and draft dialogs mounted for one identity.
  // A click during session startup must never land in a temporary account.
  if(!viewer)return <div className="panel-scroll files-panel"><PageHead title="Files" crumb="Files" sub="Opening your workspace…"/><div className="files-access-blocked" role="status"><div className="files-form-stack"><p>Checking your Admetos account…</p><a className="files-link" href={"/files?"+query.toString()}>Reload Files</a></div></div></div>;
  if (status) return <ClosedWorkspace ended={status==="ended"} viewer={viewer}/>;
  if (requested!==null && requested!==viewer.workspace.id) {
    return <WorkspaceMismatch viewer={viewer} requested={requested} resume={"/files?"+query.toString()+location.hash}/>;
  }
  // A new person or workspace gets a fresh cache and no prior selections.
  return (
    <ResourceScope key={(viewer?.person.id ?? "") + "/" + (viewer?.workspace.id ?? "")}>
      {query.has("product")?<Suspense fallback={<p role="status">Checking the app…</p>}><ProductRequest key={query.toString()} /></Suspense>:<PreviewSession><Files /></PreviewSession>}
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
  const commands = useCommands(refresh, !!picker.choose);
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
  const { uploads, dialog, review, checking } = useIntake(queue, commands.setError, usage.data);
  const display = useDisplay(commands.setError);
  const [gallery, setGallery] = useState<DriveItem[]>([]);
  const [linked, manageLinks] = useState(false);
  const [connected, manageApps] = useState(false);
  const [recognition,configureRecognition]=useState(false);
  const [activity, setActivity] = useState(false);
  const [endLinks, setEndLinks] = useState(false);
  const [structured,editStructured]=useState<DriveItem>();
  const [markup,annotate]=useState<import("./files/pdf-editor").MarkupRequest>();
  // After saving or opening a newly published version, a reader that is
  // still refreshing must not expose its old Edit action for another frame.
  const [readerGeneration,reopen]=useState(0);
  const [editor, setEditor] = useState<{ draft: Draft; target: { folder: string | null; space: DriveSpaceChoice } }>();
  const drafts=useDrafts(setEditor,tick,usage.reload);
  const panel = useRef<HTMLDivElement>(null);
  const key = inInbox ? "files:inbox" : (overview ? "overview:" : "") + driveKey(at);
  useEffect(() => {
    commands.edit(null);
    org.inspect(undefined);
    if (panel.current) panel.current.scrollTop = 0;
  }, [key, overview]);
  const previousId = useRef(id);
  const fromSuggestion = useRef(false);
  const fromHistory = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!id && previousId.current) {
      const target = fromHistory.current;
      if (target) {
        fromHistory.current = undefined;
        requestAnimationFrame(() => {
          const row = panel.current?.querySelector<HTMLElement>('[data-storage-version="' + CSS.escape(target) + '"]');
          (row ?? panel.current?.querySelector<HTMLElement>("[data-review-toggle]"))?.focus();
        });
      } else focusRow(previousId.current, 5, fromSuggestion.current ? "resume" : undefined);
      fromSuggestion.current = false;
    }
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
  const [correction,correct]=useState<{before:string;after:string}>();
  const search = (query: string,previous?:string) => {
    if(query.length>200){commands.setError("Try a shorter search. The limit is 200 characters.");return;}
    correct(previous?{before:previous,after:query}:undefined);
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
    for (const key of sourceKeys) p.delete(key);
    if(d?.textLocation&&d.versionId){
      p.set("version",d.versionId);
      for(const [key,value] of new URLSearchParams(positionQuery({location:d.textLocation})))p.set(key,value);
    }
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
  const openIncoming = (id: string, version?: string) => {
    setGallery([]);
    const p = new URLSearchParams(effective);
    p.set("item", "urn:admetos:drive:file:" + id);
    p.set("details", "1");
    p.delete("thread");
    for (const key of sourceKeys) p.delete(key);
    fromHistory.current = version;
    if (version) p.set("version", version);
    else p.delete("version");
    setParams(p);
  };
  const others: MenuItem[] = [
    { label: "Preferences", onSelect: () => org.show("options") },
    { label: "Switch workspace", onSelect: () => org.show("workspaces") },
    { label:"Devices and transfers",onSelect:()=>org.show("devices")},
    { label: "Private drafts", onSelect:drafts.show },
    { label:"Label suggestions",onSelect:()=>org.show("labelWatch")},
    { label: "File recovery", onSelect:()=>commands.showRestore([]) },
    { label: "Keyboard shortcuts", onSelect: () => org.show("keys") },
    ...(org.manager
      ? [
          {label:"Data protection",onSelect:()=>org.show("dataRules")},
          ...(usage.data?.ocr?[{label:"Text recognition",onSelect:()=>configureRecognition(true)}]:[]),
          ...(!org.personal?[{label:"Preservation",onSelect:()=>org.show("preservation")}]:[]),
          { label: "Sharing policy", onSelect: () => org.show("policy") },
          ...(!org.personal?[{label:"Member and team departures",onSelect:()=>org.show("exits")}]:[]),
          { label: "Workspace labels", onSelect: () => org.show("manageLabels") },
        ]
      : []),
    ...(org.hasTeams&&!org.personal?[{label:"Team library roles",onSelect:()=>org.show("teamRoles")}]:[]),
    { label: "Access review", onSelect: () => org.show("accessReview") },
    { label: "App shortcuts", onSelect: () => manageLinks(true) },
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
          sub={<button type="button" className="files-current-workspace" aria-label={"Switch workspace, "+workspace} aria-haspopup="dialog" onClick={()=>org.show("workspaces")}>
            <span dir="auto">{workspace}</span><SymbolIcon name="down" size={13}/>
          </button>}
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
            {correction&&correction.after===at.query&&<div className="files-correction" role="status">Spelling suggestion applied. <button type="button" className="files-link" onClick={()=>search(correction.before)}>Undo correction</button></div>}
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
            {(org.profile.labelWatch||org.panel==="labelWatch")&&<LabelChecks key={org.profile.labelWatch?.id??"off"} openFile={openIncoming} notice={!!overview&&!picker.choose}/>}
            {inInbox ? (
              <Inbox open={openIncoming} storage={usage.data} />
            ) : (!bare || org.ready) && org.settingsLoaded && (view !== "home" || display.ready) ? (
              <Directory
                search={search}
                overview={overview}
                choose={picker.choose}
                chooseFolder={picker.chooseFolder}
                pickerPlan={picker.plan}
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
                onVersion={openIncoming}
                onOpen={(d, order, details, suggested) => {
                  fromSuggestion.current = !!suggested;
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
              key={org.details.id+":"+org.sidePreview}
              onOpen={(item) => {
                if (item.kind === "folder") org.visit({ folder: item.id, space: item.space });
                else {
                  setGallery(org.neighbors.length ? org.neighbors : [item]);
                  org.inspect(undefined);
                  preview(item);
                }
              }}
            />
          )}
        </div>
        {connected && <ConnectedApps close={() => manageApps(false)} />}
        {recognition&&<RecognitionSettings close={()=>configureRecognition(false)}/>}
        {org.panel==="dataRules"&&<DataRules close={()=>org.show(undefined)} refresh={refresh}/>}
        {org.teamMove&&<Suspense fallback={<p role="status">Opening team transfer…</p>}><TeamMove key={org.teamMove.id} item={org.teamMove}/></Suspense>}
        {org.handoff&&<OfferHandoff key={org.handoff} id={org.handoff} close={()=>org.offer(undefined)}/>}
        {org.panel==="exits"&&<ExitBoard close={()=>org.show(undefined)}/>}
        {org.panel==="accessReview"&&<SecurityReview close={()=>org.show(undefined)} changed={refresh}/>}
        {org.panel === "policy" && <SharingPolicy close={() => org.show(undefined)} />}
        <OrganizationDialogs current={at.collection} />
        <CommandDialogs commands={commands} />
        {id && !editor && (
          <Viewer
            choose={picker.choose}
            key={id+":"+readerGeneration}
            gallery={gallery}
            thumbnails={!org.settings.appearance?.iconsOnly}
            id={id}
            tick={tick}
            personal={personal}
            review={review}
            initialVersion={params.get("version") ?? undefined}
            details={params.has("details")}
            destination={{
              label: personal ? "My files" : "Only me",
              member: viewer && !picker.choose ? {
                workspace: viewer.workspace.name,
                actor: {workspace:viewer.workspace.id,person:viewer.person.id},
                space: personal ? "workspace" : "private",
                saved: (entry) => {
                  refresh();
                  if (entry) preview(entry);
                },
              } : undefined,
              save: (sources) => {
                const space = personal ? "workspace" : "private";
                // The archive dialog already reviewed every path and the private root.
                uploads.add(sources, { space, folder: null }, "picker", true);
                go({ space });
              },
            }}
            onStep={(d) => preview(d, false, true)}
            onClose={() => preview(undefined, false, true)}
            onChange={refresh}
            onShare={commands.setSharing}
            onStructured={editStructured}
            onMarkup={annotate}
            onEdit={(draft) => setEditor({ draft, target: { folder: null, space: personal ? "workspace" : "private" } })}
          />
        )}
        {markup&&<Suspense fallback={<p role="status">Opening PDF editor…</p>}>
          <MarkupEditor {...markup} personal={personal} review={review}
            close={()=>annotate(undefined)}
            saved={item=>{
              annotate(undefined);
              reopen(n=>n+1);
              refresh();
              if(item.id!==markup.item.id)setGallery([]);
              preview(item,false,!!id);
            }}/>
        </Suspense>}
        {structured&&<Suspense fallback={null}>
          <StructuredEditor item={structured} personal={personal} review={review}
           resume={draft=>{editStructured(undefined);setEditor({draft,target:{folder:null,space:personal?"workspace":"private"}});}}
           close={()=>editStructured(undefined)}
           saved={item=>{
             editStructured(undefined);
             reopen(n=>n+1);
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
              onRevoked={()=>{
                setEditor(undefined);
                setGallery([]);
                if(id)preview(undefined,false,true);
                refresh();
              }}
              onSaved={(item,cleanupFailed) => {
                setEditor(undefined);
                reopen(n=>n+1);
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
        {linked&&<Modal open title="App shortcuts" onClose={()=>manageLinks(false)} footer={<Button onClick={()=>manageLinks(false)}>Done</Button>}>
          <LinkedItems tick={tick} changed={refresh}/>
        </Modal>}
        {params.get("reference")&&!params.has("pick")&&!id&&<LinkRecord key={params.get("reference")!} initial={params.get("reference")!}
          location={personal?"workspace":"private"} close={()=>go({space:personal?"workspace":"private"})}
          added={()=>{refresh();go({space:personal?"workspace":"private"});commands.setStatus({text:"App shortcut added for you."});}}/>}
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
