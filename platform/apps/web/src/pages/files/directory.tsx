import { RowAction, InlineAction } from "../../components/actions";
import type { RefObject } from "react";
import { FolderArt } from "../../components/file-art";
import { deferredView } from "./deferred";
import { personalAudience, workspaceAudience } from "../../lib/files-destination";
import {EmptyTrash,TrashProgressPanel} from "./empty-trash";
import {mayPurge,allowed} from "./team-rights";
import {useOfflinePanel} from "./offline";
import {useRestrictions} from "./delivery";
import {LibraryAllowance} from "./budgets";
import {lazy,Suspense, useCallback, useEffect, useRef, useState } from "react";
import type { DriveAt } from "../../client/port";
import type { DriveFolderView, DriveItem, DrivePlace, DriveSpaceChoice, DriveUsageView } from "../../client/types";
import { Add, Folder, Upload } from "../../components/icons";
import { Load } from "../../components/load";
import { dashboardPilot, workspacePage } from "../../lib/dashboard";
import { Button, InputField, Modal, inputCls, buttonCls } from "../../components/ui";
import { useClient, type Resource } from "../../lib/data";
import { appName, now } from "../../lib/format";
import { useShell } from "../../shell";
import type { Destination } from "./browser/model";
import { driveKey } from "./actions/locations";
import { finishEdit, focusRow, freshFolderName, NEW_FOLDER, validName } from "./actions/naming";
import { Browser } from "./browser";
import { Filter, Options } from "./browser/filters";
import type { View } from "./browser/model";
import type { DisplaySettings } from "./display";
import type { Commands } from "./actions/use-commands";
import { newDraft, type Draft } from "./draft";
import { droppedFiles, sourceFiles } from "../../lib/file-drop";
import { displayBytes } from "./formats";
import { Guide } from "./guide";
import {parseSearch,searchText} from "../../lib/files-search";
import { useBrowse, type BrowseControls } from "./browse";
import { usePages } from "./paging";
import { AskForAccess } from "./request-access";
import { ClipboardBar } from "./transfer-actions";
import { useDevicePaste } from "./paste-files";
import { Quarantine } from "./inspection";
import { useOrganizer } from "./organizer";
import {LinkedItems,LinkRecord} from "./linked";
import { Suggestions } from "./navigation";
import { Shortcuts } from "./shortcuts";
import { SymbolIcon } from "./symbol";
import {CollectionCheck} from "./source-check";
import { CatchUp } from "./catch-up";
import { Recovery } from "./recovery";
import type { useIntake } from "./intake";

const StorageSummary = deferredView("storage details", () => import("./storage").then((m) => m.StorageSummary));
const FolderRecovery = deferredView("upload recovery", () => import("./folder-recovery").then((m) => m.FolderRecovery));
const SearchAnswers = deferredView("search tools", () => import("./sources").then((m) => m.SearchAnswers));
const TeamRoles = deferredView("team access", () => import("./library-roles").then((m) => m.TeamRoles), (props) => props.close());

const Templates=lazy(()=>import("./templates"));
const Encryption=lazy(()=>import("./encryption"));
const ProtectedOffice=lazy(()=>import("./protected"));
const MeetingProject=lazy(()=>import("./projects"));
const MeetingLinks=lazy(()=>import("./projects").then(m=>({default:m.MeetingLinks})));
const Imports=lazy(()=>import("./imports"));
const Capture=lazy(()=>import("./capture"));
interface Props {
  connectedApps: () => void;
  review:import("./intake").Review;
  search:(query:string,previous?:string)=>void;
  overview: boolean;
  choose?: import("./picker").Choose;
  chooseFolder?: import("./picker").Choose;
  multiple?:boolean;
  pickerPlan?: import("./picker").PickerPlan;
  at: DriveAt;
  view: View;
  space: DriveSpaceChoice;
  tick: number;
  display: DisplaySettings;
  commands: Commands;
  usage: Resource<DriveUsageView>;
  go: (to: Destination) => void;
  uploads: ReturnType<typeof useIntake>["uploads"];
  onVersion: (id: string, version: string) => void;
  onOpen: (item: DriveItem, order: DriveItem[], details?: boolean, suggested?: boolean) => void;
  onCreate: (draft: Draft, place: DrivePlace) => void;
}

const headings: Record<View, string> = {
  collection: "Collection",
  home: "My files",
  recent: "Recent",
  starred: "Starred",
  shared: "Shared with me",
  apps: "App files",
  trash: "Trash",
  storage: "Storage",
  search: "Search results",
};
const states: Record<View, [string, string]> = {
  collection: ["Collect items here", "Choose Add to collection on any file or folder you can access."],
  home: ["Add your first file", "Drop files here or choose them from your device."],
  recent: ["No recent files", "Files you open will appear here."],
  starred: ["No starred items", "Use the star beside a file or folder to keep it here."],
  shared: ["Nothing shared yet", "Files and folders shared directly with you will appear here."],
  apps: ["No app files", "Attachments from your connected apps will appear here when you have access."],
  trash: ["The trash is empty", "Items moved here can be restored for 30 days."],
  storage: ["No files to show", "Your largest files will appear here."],
  search: ["No results", "Check the spelling or try a shorter search."],
};

type UploadInputs = {
  files: RefObject<HTMLInputElement | null>;
  directory: RefObject<HTMLInputElement | null>;
};

export function Directory(props: Props) {
  const fileInput = useRef<HTMLInputElement>(null);
  const directoryInput = useRef<HTMLInputElement>(null);
  const input = { files: fileInput, directory: directoryInput };
  const { at, tick, view, space, go, usage, overview } = props;
  const org = useOrganizer();
  const offline = useOfflinePanel();
  const { viewer } = useShell();
  const [roles,openRoles]=useState(false);
  const personal = viewer?.workspace.personal ?? true;
  const { members, spaces } = org;
  const manager = viewer?.workspace.role === "owner" || viewer?.workspace.role === "admin";
  const trashSpaces = [
    ...(personal ? [{ value: "workspace", label: "My files" }] : spaces),
    ...(manager ? [{ value: "apps", label: "App files" }] : []),
  ];
  const controls = useBrowse(view, props.display, members.data?.members ?? [],view==="search"&&at.query?{value:at.query,apply:props.search}:undefined,org.settings.appearance?.mixed);
  const browseAt = { ...at, browse: controls.browse };
  const pages = usePages(driveKey(controls.defaults ? at : browseAt), browseAt);
  const { resource } = pages;
  const prev = useRef(tick);
  useEffect(() => {
    if (prev.current !== tick) {
      prev.current = tick;
      resource.reload();
    }
  }, [tick, resource.reload]);
  // Recently published files can reach this page before their previews
  // finish. Refresh only the first visible page, with a finite retry budget.
  const newestMissingCover=!org.iconsOnly && usage.data?.renderer && view!=="trash" && resource.data && !resource.error && resource.data.items.length<=100
    ? resource.data.items.filter(item=>!item.thumbnail && item.versionId && (item.sizeBytes??Infinity)<=20*1024**2 &&
      /\.(?:pdf|docx|pptx|xlsx|odt|ods|odp|mp4|mov|webm|ogv|m4v|avi|mkv|png|jpe?g|gif|webp|heic|heif|avif|tiff?|psd)$/i.test(item.name))
      .sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))[0] : undefined;
  useEffect(()=>{
    if(!newestMissingCover || !props.uploads.available || pages.loading || Math.abs(Date.now()-Date.parse(newestMissingCover.updatedAt))>60000)return;
    const timers=[2400,8000,23000].map(delay=>setTimeout(()=>{
      if(document.visibilityState==="visible"&&navigator.onLine)resource.reload();
    },delay));
    return ()=>timers.forEach(clearTimeout);
  },[newestMissingCover?.versionId,props.uploads.available,pages.loading,resource.reload]);
  const home = resource.data?.folder?.space ?? space;
  const folder = resource.data?.folder;
  const outside = folder?.app ? "apps" : folder?.sharedSpace ? "shared" : undefined;
  const trashScope=at.view==="apps"?"apps":home;
  const trashLabel=at.view==="apps"?"App files":org.spaceName(home);
  const teamLabel = spaces.find((s) => s.value === home)?.label;
  const collection = org.profile.collections.find((c) => c.id === at.collection);
  const folderItem = !props.choose && !props.chooseFolder && view === "home" ? folder?.current : undefined;
  const currentChoice = props.chooseFolder && view === "home" && folder?.id === at.folder && !resource.error ? folder?.current : undefined;
  const flags = useRestrictions(folderItem ? [folderItem] : currentChoice ? [currentChoice] : [], tick);
  const offerFolder = currentChoice && !flags[currentChoice.id]?.denied.includes("apps") && props.pickerPlan?.([currentChoice]).additions.length;
  const denied = folderItem && flags[folderItem.id]?.denied;
  const sources = resource.data?.items.filter(d => d.versionId && d.app === "drive").slice(0,10) ?? [];
  const highlights = () => props.commands.ask({items: sources, highlights: true, group: true});
  const here = {space:home, folder:at.folder ?? null};
  const switchAtRoot = !outside && !personal && !at.folder && view === "home";
  const title =
    folder?.name ??
    collection?.name ??
    (overview ? "Home" : view === "home" && !personal ? org.spaceName(home) + (home === "workspace" ? " workspace" : "") : headings[view]);
  const workspace = viewer?.workspace.name || "Workspace";
  const audience =
    home === "workspace"
      ? personal ? personalAudience : workspaceAudience(workspace)
      : home === "private"
        ? at.folder
          ? "Private space · folder grants apply"
          : "Only you have access unless you share"
        : (teamLabel ?? "Team") + " members have access by role";
  return (
    <>
      <div className="files-heading" data-pick-folder={!!offerFolder}>
        <div className="files-context">
          {at.folder && (
            <nav className="files-path" aria-label="Folder path">
              {outside ? (
                <RowAction onClick={() => go({ view: outside })}>{outside === "apps" ? "Apps" : "Shared with me"}</RowAction>
              ) : (
                <RowAction
                  {...org.drag.target({ space: home, folder: null, name: org.spaceName(home), limited: false })}
                  onClick={() => go({ space: home })}
                >
                  {home === "workspace" && !personal ? workspace + " workspace" : org.spaceName(home)}
                </RowAction>
              )}
              {resource.data?.path.map((f, i, path) => (
                <span key={f.id}>
                  {" "}
                  /{" "}
                  <RowAction
                    {...(!outside && org.drag.target({ space: home, folder: f.id, name: f.name, parents: path.slice(0,i).map(p=>p.id) }))}
                    onClick={() => go({ folder: f.id, space: home })}
                    title={f.name}
                  >
                    {f.name}
                  </RowAction>
                </span>
              ))}
            </nav>
          )}
          <div className="files-title" data-current-folder={folderItem?.id} data-space-heading={switchAtRoot && !overview}>
            <h2 title={title} dir="auto">{title}</h2>
            {folderItem && (
              <Options
                buttonClass="files-glyph files-folder-actions"
                label="Folder actions"
                align="start"
                items={[
                  { label:"View details", onSelect:() => org.inspect(folderItem) },
                  { label:"Search in folder", onSelect:() => go({...here,folder:folderItem.id,searchFolder:true}) },
                  ...(allowed(folderItem,"share") ? [{ label:"Share", onSelect:() => props.commands.setSharing(folderItem) }] : []),
                  { label:"Copy link", onSelect:() => props.commands.run("link",[folderItem],here) },
                  ...(org.canTransfer(folderItem)&&!denied?.includes("share") ? [{label:"Move to team library…",onSelect:()=>org.transfer(folderItem)}] : []),
                  ...(sources.length ? [{ label:"Highlights", onSelect:highlights }] : []),
                  ...(offline && !folderItem.limited && folderItem.app==="drive" && !denied?.includes("offline") ? [{label:"Make available offline",onSelect:()=>offline.batch([folderItem])}] : []),
                  ...(!outside && !folderItem.limited && !denied?.includes("offline") ? [
                    { label:"Sync folder", onSelect:() => org.syncFolder({root:folderItem.id,name:folderItem.name,space:home}) },
                    ...(!denied?.includes("external")&&!props.choose&&!props.chooseFolder?[{label:"Connect to computer",onSelect:()=>org.showDesktop({root:folderItem.id,name:folderItem.name})}]:[]),
                  ] : []),
                  ...(!denied?.includes("download") ? [{ label:"Download as ZIP", onSelect:() => props.commands.run("download",[folderItem],here) }] : []),
                  { label:"Add to collection", onSelect:() => org.select({action:"collect",items:[folderItem]}) },
                  { label:"Folder color…", onSelect:() => props.commands.run("color",[folderItem],here) },
                ]}
              >
                <SymbolIcon name="down" size={16} />
              </Options>
            )}
            {switchAtRoot && (
              <Filter
                heading={!overview}
                label="Space"
                value={home}
                options={spaces.map((s) => (s.value === "workspace" ? { ...s, label: workspace + " workspace" } : s))}
                onChange={(v) => go({ space: v as DriveSpaceChoice, view, overview })}
              />
            )}
            {view === "trash" && trashSpaces.length > 1 && (
              <Filter
                label="Space"
                value={at.view === "apps" ? "apps" : home}
                options={trashSpaces}
                onChange={(v) => go(v === "apps" ? { view, appTrash: true } : { view, space: v as DriveSpaceChoice })}
              />
            )}
          </div>
        </div>
        {!!offerFolder && currentChoice && (
          <Button variant="primary" size="sm" onClick={() => props.chooseFolder?.(currentChoice)}>Choose this folder</Button>
        )}
        {view === "apps" && !props.choose && !props.chooseFolder && (
          <Button onClick={props.connectedApps}>Connected apps</Button>
        )}
        {!props.choose && !props.chooseFolder && collection && sources.length > 0 && <Button onClick={highlights}>Highlights</Button>}
        {!props.choose&&!props.chooseFolder&&!outside&&view==="home"&&home.startsWith("team:")&&!at.folder&&<Button onClick={()=>openRoles(true)}>Team roles</Button>}
        {roles&&<TeamRoles initial={home.slice(5)} close={()=>openRoles(false)} refresh={props.commands.refresh}/>}
        {collection && <Button onClick={() => org.editGroup(collection)}>Edit collection</Button>}
        {view === "trash" && resource.data && !controls.filtered && resource.data.items.length > 0 && resource.data.items.every(mayPurge) && (
          <EmptyTrash key={trashScope} space={trashScope} label={trashLabel} commands={props.commands}/>
        )}
        {view === "home" && resource.data && resource.data.writable !== false && (
          <CreateButtons
            {...props}
            input={input}
            scanLabel={folder?.name??(home==="private"&&!personal?"Only me":personal?"My files":title)}
            scanAudience={folder?.limited?"Limited access. Only invited people and groups can open this folder.":outside==="apps"?"This app can open files added here.":outside==="shared"?"Everyone who can access this folder can open this scan.":audience + (at.folder && home!=="private"?" Folder grants also apply.":"")}
            limitedAllowed={!personal && !outside && home !== "private" && !folder?.limited}
            here={{ space: home, folder: at.folder ?? null }}
          />
        )}
      </div>
      {folder?.limited && view === "home" && (
        <div className="files-audience">
          <span>
            <SymbolIcon name="lock" size={15} />
            Limited access · Only invited members and teams can open this folder.
          </span>
          {!personal&&<InlineAction className="files-link" onClick={()=>go({ view:"home",space:"private" })}>Switch to Only me</InlineAction>}
        </div>
      )}
      {!outside && !folder?.limited && view === "home" && resource.data && (
        <div className="files-audience">
          <span>
            <SymbolIcon name={home === "private" ? "lock" : "people"} size={15} />
            {audience}{at.folder && home!=="private" ? " Folder grants also apply." : ""}
          </span>
          {!personal&&home!=="private"&&!props.choose&&!props.chooseFolder&&<LibraryAllowance area={home} tick={tick}/>}
          {!personal && (home !== "private"||!!at.folder) && (
            <InlineAction className="files-link" onClick={() => go({ view: "home", space: "private", overview })}>
              {home==="private" ? "Go to private root" : "Switch to Only me"}
            </InlineAction>
          )}
        </div>
      )}
      {view === "collection" && (
        <CollectionCheck collection={at.collection} tick={tick} refresh={props.commands.refresh}/>
      )}
      {view==="search"&&at.query&&resource.data?.suggestion&&!resource.error&&(
       <div role="status" className="files-correction">
        Did you mean <InlineAction type="button" className="files-link" onClick={()=>props.search(searchText(resource.data!.suggestion!,parseSearch(at.query!,true).filters??{}),at.query)}>{resource.data.suggestion}</InlineAction>?
       </div>
      )}
      {!props.choose&&!props.chooseFolder&&view==="search"&&!controls.trashSearch&&at.query&&resource.data&&!resource.error&&<SearchAnswers key={JSON.stringify([at,controls.browse,tick])} items={resource.data.items} question={at.query} ask={props.commands.ask}/>}
      {overview&&!props.choose&&!props.chooseFolder&&<CatchUp tick={tick}/>}
      {overview && org.canSuggest && !props.choose && !props.chooseFolder && <Suggestions display={props.display} open={(d, all) => props.onOpen(d, all, false, true)} />}
      {view==="home"&&resource.data?.folder?.meeting&&at.folder&&!props.choose&&!props.chooseFolder&&<Suspense fallback={null}><MeetingLinks key={at.folder} folder={at.folder} tick={tick} open={props.onOpen}/></Suspense>}
      {view === "home" && resource.data && !props.choose && !props.chooseFolder && (
        <LinkedItems key={"linked:" + (at.folder ?? home)} tick={tick} location={at.folder ?? home} changed={props.commands.refresh} />
      )}
      {view === "home" && resource.data && (
        <Shortcuts picker={!!(props.choose||props.chooseFolder)} key={"shortcuts:" + (at.folder ?? home)} location={at.folder ?? home} open={props.onOpen} />
      )}
      {overview && (
        <div className="files-suggest-title files-home-heading">
          <h3>{personal ? "My files" : org.spaceName(home) + (home === "workspace" ? " workspace" : "")}</h3>
          <RowAction onClick={() => go({ space: home })}>Open location</RowAction>
        </div>
      )}
      {view === "storage" && (
        <StorageSummary
          openVersion={props.choose || props.chooseFolder ? undefined : props.onVersion}
          manager={manager}
          tick={tick}
          name={viewer?.workspace.name ?? "Your account"}
          usage={usage.data}
          reload={usage.reload}
          trash={() => go({ view: "trash" })}
        />
      )}
      {view === "storage" && <FolderRecovery
        key={viewer?.person.id + ":" + viewer?.workspace.id}
        workspace={viewer?.workspace.name ?? "Your workspace"}
        available={props.uploads.available}
        tick={tick}
        refresh={usage.reload}
      />}
      {view === "storage" && <Quarantine tick={tick} refresh={props.commands.refresh} />}
      {(view === "storage" || (view === "home" && props.uploads.available && !!usage.data?.reservedBytes)) && (
        <Recovery
          key={viewer?.person.id + ":" + viewer?.workspace.id + ":" + view}
          workspace={viewer?.workspace.name ?? "Your workspace"}
          available={props.uploads.available}
          tick={tick}
          reload={() => { usage.reload(); props.commands.refresh(); }}
          resume={props.uploads.resume}
          review={view === "storage" ? undefined : () => go({ view: "storage" })}
        />
      )}
      {view==="trash"&&<TrashProgressPanel key={trashScope} space={trashScope} label={trashLabel} tick={tick} refresh={props.commands.refresh}/>}
      {view === "trash" && (
        <p className="files-notice files-trash-search">
          Items use storage until you delete them permanently or 30 days pass.
          {!props.choose && !props.chooseFolder && <InlineAction type="button" className="files-link" onClick={(e)=>{
            const field=e.currentTarget.closest(".files-page")?.querySelector<HTMLInputElement>(".files-search input");
            props.search("in:trash");
            requestAnimationFrame(()=>field?.focus());
          }}>Search all Trash</InlineAction>}
        </p>
      )}
      {controls.trashSearch && (
        <p className="files-notice" role="status">
          {controls.incompatibleSharing
            ? "Remove sharing filters to search Trash."
            : "Searching deleted names across accessible spaces. Dates refer to when items moved to Trash. Restore a folder to see its contents."}
        </p>
      )}
      {folder?.app && <p className="files-notice">This folder belongs to {appName(folder.app)}. Files added here are accessible to the app.</p>}
      {outside === "shared" && resource.data?.writable && (
        <p className="files-notice">Files you add here will be shared with everyone who can access this folder.</p>
      )}
      {view === "home" && resource.data?.writable === false && (
        <p className="files-notice">You can view this folder. Ask an editor to add files.</p>
      )}

      {at.folder && resource.status === "error" && ["not_found", "forbidden"].includes(resource.error.code) ? (
        <AskForAccess id={at.folder} refresh={resource.reload} />
      ) : (
        <Load r={resource} rows={6}>
          {(data) => <Contents {...props} input={input} controls={controls} pages={pages} data={data} home={home} spaceLabel={teamLabel} />}
        </Load>
      )}
    </>
  );
}

// The controls and directory body share the same keyed location. A picker
// opened in one folder cannot silently retarget after a navigation.
function CreateButtons({ input, go, choose:picker, chooseFolder, commands, here, uploads, onCreate, usage, limitedAllowed,review,scanLabel,scanAudience }: Props & { input: UploadInputs; here: DrivePlace; limitedAllowed: boolean;scanLabel:string;scanAudience:string }) {
  const {accountCopies}=useOrganizer();
  const [capture,scan]=useState(false);
  const [importing,migrate]=useState(false);
  const [project,collect]=useState(false);
  const [template,offer]=useState(false);
  const [privacy,encrypt]=useState(false);
  const [opening,openProtected]=useState(false);
  const [linking,link]=useState(false);
  const [guide,showGuide]=useState(false);
  const [limited, ask] = useState(false);
  const [name, update] = useState("");
  const client = useClient();
  const createLimited = async () => {
    if (!validName(name) || commands.busy) return;
    let id = "";
    const success = await commands.act("Creating a limited folder", async () => {
      id = (await client.files({ op: "limited", location: here.folder ?? here.space, name: name.trim() })).id;
    });
    if (!success) return;
    ask(false);
    commands.setSharing({
      id,
      kind: "folder",
      limited: "root",
      name: name.trim(),
      space: "private",
      urn: ("urn:admetos:drive:folder:" + id) as DriveItem["urn"],
      sizeBytes: null,
      app: "drive",
      updatedAt: new Date(now()).toISOString(),
      by: { kind: "user", name: null },
    });
  };
  const { files, directory } = input;
  const attachDirectory = useCallback((el: HTMLInputElement | null) => {
    directory.current = el;
    el?.setAttribute("webkitdirectory", "");
  }, [directory]);
  const choose = (el: HTMLInputElement) => {
    if (el.files?.length) uploads.add(sourceFiles(Array.from(el.files)), here);
    el.value = "";
  };
  const makeFolder = () => commands.edit(NEW_FOLDER);
  return (
    <div className="files-create">
      <input ref={files} type="file" multiple hidden aria-label="Upload files" onChange={(e) => choose(e.currentTarget)} />
      <input
        ref={attachDirectory}
        type="file"
        multiple
        hidden
        aria-label="Upload folder"
        onChange={(e) => choose(e.currentTarget)}
      />
      <Options
        buttonClass="files-new"
        label="New"
        align="start"
        items={[
          { label: "New folder", onSelect: makeFolder },
          ...(limitedAllowed
            ? [
                {
                  label: "Limited folder",
                  onSelect: () => {
                    update("");
                    ask(true);
                  },
                },
              ]
            : []),
          { label: "Upload files", onSelect:()=>files.current?.click() },
          { label: "Upload folder", onSelect: () => directory.current?.click() },
          ...(!picker&&!chooseFolder?[{label:"Meeting folder",onSelect:()=>collect(true)},{label:"Add app shortcut",onSelect:()=>link(true)},{label:"Import from Drive",onSelect:()=>migrate(true)},{label:"Receive a file",onSelect:()=>accountCopies(null)}]:[]),
          { label: "Scan document", onSelect:()=>scan(true) },
          ...(!picker&&!chooseFolder?[{label:"Encrypted file",onSelect:()=>encrypt(true)},{label:"Open protected Office file",onSelect:()=>openProtected(true)}]:[]),
          ...(!picker&&!chooseFolder?[{label:"Templates and forms",onSelect:()=>offer(true),separator:true}]:[]),
          { label: "Document · Word", onSelect: () => onCreate({...newDraft("text"),name:"Untitled.docx",writer:{kind:"blank"}},here), separator:!!picker||!!chooseFolder },
          { label: "Document · Markdown", onSelect: () => onCreate(newDraft("markdown"), here) },
          { label: "Workbook · Excel", onSelect: () => onCreate({...newDraft("table"),name:"Untitled.xlsx",book:{kind:"blank"}}, here) },
          { label: "Presentation · PowerPoint", onSelect:()=>onCreate({...newDraft("text"),name:"Untitled.pptx",deck:{kind:"blank"}},here) },
          { label: "Spreadsheet · CSV", onSelect: () => onCreate(newDraft("table"), here) },
          { label: "Code snippet", onSelect: () => onCreate(newDraft("code"), here) },
          { label: "Text file", onSelect: () => onCreate(newDraft("text"), here) },
          {label:"Supported formats",onSelect:()=>showGuide(true),separator:true},
        ]}
      >
        <Add size={16} /> New
      </Options>
      <Button className="files-new-folder" onClick={makeFolder}>
        <Folder size={16} />
        New folder
      </Button>
      <Button variant="primary" disabled={!!usage.data?.writesHeld && usage.data.bytes+(usage.data.reservedBytes??0)>=(usage.data.freeBytes??0)} onClick={() => files.current?.click()}>
        <Upload size={16} />
        Upload
      </Button>
      {linking&&<LinkRecord location={here.folder??here.space} close={()=>link(false)} added={()=>{link(false);commands.refresh();commands.setStatus({text:"App shortcut added for you."});}}/>}
      {template&&<Suspense fallback={<p role="status">Loading templates…</p>}><Templates here={here} name={scanLabel} close={()=>offer(false)} draft={d=>{offer(false);onCreate(d,here)}}/></Suspense>}
      {privacy&&<Suspense fallback={<p role="status">Opening local encryption…</p>}><Encryption close={()=>encrypt(false)} saved={commands.refresh}/></Suspense>}
      {opening&&<Suspense fallback={<p role="status">Opening local viewer…</p>}><ProtectedOffice close={()=>openProtected(false)} saved={commands.refresh}/></Suspense>}
      {project&&<Suspense fallback={<p role="status">Opening meeting folder…</p>}><MeetingProject close={()=>collect(false)} open={(folder,personal)=>{collect(false);commands.refresh();go({folder,space:personal?"workspace":"private"})}}/></Suspense>}
      {importing&&<Suspense fallback={<p role="status">Loading import…</p>}><Imports close={()=>{migrate(false);commands.refresh()}} open={(folder,personal)=>{migrate(false);commands.refresh();go({folder,space:personal?"workspace":"private"})}}/></Suspense>}
      {capture&&<Suspense fallback={<p role="status">Opening scanner…</p>}><Capture destination={here} label={scanLabel} audience={scanAudience} ocr={!!usage.data?.ocr} review={review} close={()=>scan(false)} done={commands.refresh}/></Suspense>}
      {guide && <Guide usage={usage.data} close={()=>showGuide(false)}/>}
      {limited && (
        <Modal
          open
          title="New limited folder"
          onClose={() => ask(false)}
          footer={
            <>
              <Button onClick={() => ask(false)}>Cancel</Button>
              <Button variant="primary" disabled={!validName(name)} loading={commands.busy} onClick={() => void createLimited()}>
                Create and choose people
              </Button>
            </>
          }
        >
          <div className="files-form-stack">
            <label>
              Folder name
              <InputField
                className={inputCls}
                autoFocus
                aria-label="Limited folder name"
                value={name}
                maxLength={255}
                onChange={(e) => update(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) void createLimited();
                }}
              />
            </label>
            <p>
              Only you and the workspace members or teams you choose will see this entry. Parent permissions, public links and agents cannot open
              it.
            </p>
            <p>The original stays in Only me. Downloading, copying or deleting this parent leaves your limited folder separate.</p>
          </div>
        </Modal>
      )}
    </div>
  );
}

function Contents(
  props: Props & {
    input: UploadInputs;
    controls: BrowseControls;
    pages: ReturnType<typeof usePages>;
    data: DriveFolderView;
    home: DriveSpaceChoice;
    spaceLabel?: string;
  },
) {
  const { data, home, spaceLabel, view, at, usage, commands, display, go, uploads, onOpen } = props;
  const client = useClient();
  const org = useOrganizer();
  const { viewer } = useShell();
  const personal = viewer?.workspace.personal ?? true;
  const here: DrivePlace = { space: home, folder: at.folder ?? null };
  const { items, cursor } = data;
  const { more, loading, error } = props.pages;
  const { editing, edit, session } = commands;
  const draft: DriveItem | null =
    editing === NEW_FOLDER
      ? {
          id: NEW_FOLDER,
          name: freshFolderName(items),
          urn: "urn:admetos:drive:folder:new" as DriveItem["urn"],
          kind: "folder",
          sizeBytes: null,
          app: "drive",
          updatedAt: new Date(now()).toISOString(),
          by: { kind: "user", name: viewer?.person.name ?? null },
        }
      : null;
  const named = (d: DriveItem, name: string | null) =>
    finishEdit(
      session,
      async () => {
        if (name === null) return d.id;
        if (d.id === NEW_FOLDER) {
          let made = "";
          const ok = await commands.act("Making a folder", async () => {
            made = (await client.driveNewFolder({ name, parent: here.folder, ...(here.folder ? {} : { space: home }) })).id;
          });
          return ok ? made : false;
        }
        if (name !== d.name && !(await commands.act("Renaming", () => client.driveRename(d.id, name)))) return false;
        return d.id;
      },
      {
        close: () => edit(null),
        focus: (id) => {
          if (id !== NEW_FOLDER) focusRow(id);
        },
      },
    );
  const canDrop = view === "home" && data.writable !== false && (!usage.data?.writesHeld || usage.data.bytes+(usage.data.reservedBytes??0)<(usage.data.freeBytes??0));
  useDevicePaste(
    canDrop && !props.choose && !props.chooseFolder && !commands.busy && !commands.clip && !editing,
    (sources) => uploads.add(sources, here, "paste"),
    commands.setError,
  );
  const [dragging, setDragging] = useState(false);
  const drop = (transfer: DataTransfer, destination?: DriveItem) => {
    const place = destination ? { folder: destination.id, space: destination.space ?? home } : here;
    void droppedFiles(transfer).then(
      (sources) => uploads.drop(sources, place),
      (e) => commands.setError(e instanceof Error ? e.message : "Couldn’t read these files."),
    );
  };
  const label = data.folder?.name ?? (personal ? "My files" : (spaceLabel ?? "My files"));
  const [heading, body] = states[view];
  const empty = cursor ? (
    <div className="files-empty">
      <h2 tabIndex={-1}>More files available</h2>
      <p>Load the next page to continue browsing.</p>
    </div>
  ) : (
    <div className="files-empty" data-directory={view==="home"}>
      <div className="files-empty-art" aria-hidden>
        <FolderArt large />
      </div>
      <h2 tabIndex={-1}>
        {view==="home" && <span className="files-only-links">No files stored here</span>}
        <span className="files-no-links">{data.folder ? "This folder is empty" : heading}</span>
      </h2>
      <p>{view === "home" && !canDrop ? "Files added to this folder will appear here." : body}</p>
      {canDrop && (
        <div className="files-first-upload">
          <Button variant="primary" disabled={commands.busy} onClick={() => props.input.files.current?.click()}>
            <Upload size={15} /> Choose files
          </Button>
          <Button disabled={commands.busy} onClick={() => props.input.directory.current?.click()}>
            <Folder size={15} /> Upload folder
          </Button>
        </div>
      )}
      {canDrop && !!usage.data?.maxFileBytes && <small>Up to {displayBytes(usage.data.maxFileBytes)} per file</small>}
      {view === "apps" && !props.choose && !props.chooseFolder && dashboardPilot && viewer ? (
        <a className={buttonCls("primary")} href={workspacePage(viewer.workspace.slug, "products")}>Browse products</a>
      ) : view !== "home" && <Button onClick={() => go({ space: home })}>Go to My files</Button>}
    </div>
  );
  return (
    <div
      className="files-dropzone"
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = canDrop ? "copy" : "none";
        if (canDrop) setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        if (canDrop && e.dataTransfer.types.includes("Files")) drop(e.dataTransfer);
      }}
    >
      <ClipboardBar commands={commands} here={here} label={label} writable={canDrop} />
      <Browser
        collection={props.at.collection}
        controls={props.controls}
        total={data.total}
        at={{...at,browse:props.controls.browse}}
        scopeLabel={
          view==="search"?"Search results · "+(at.query??""):
          view==="collection"?(org.profile.collections.find(c=>c.id===at.collection)?.name??headings[view]):
          view==="trash"?headings[view]+" · "+(at.view==="apps"?"App files":org.spaceName(home)):
          view==="home"?[data.folder?.sharedSpace?"Shared with me":data.folder?.app?appName(data.folder.app):org.spaceName(home),
            ...data.path.map(f=>f.name),data.folder?.name].filter(Boolean).join(" / "):headings[view]
        }
        collecting={loading}
        choose={props.choose}
        chooseFolder={props.chooseFolder}
        pickerPlan={props.pickerPlan}
        multiple={props.multiple}
        items={items}
        view={view}
        display={display}
        personal={personal}
        recent={commands.recent}
        busy={commands.busy}
        editing={editing}
        draft={draft}
        onName={named}
        onOpen={(item, order, details) => {
          if (item.kind === "folder") {
            void client.drivePreference(item.id, "open").catch(() => undefined);
            go({ folder: item.id, space: item.space ?? home });
          } else onOpen(item, order, details);
        }}
        onAction={(action, selected, to) => {
          const d = selected[0]!;
          if (action === "within") go({ folder: d.id, space: d.space ?? home, searchFolder: true });
          else if (action === "rename") edit(d.id);
          else if (action === "location") org.locate(d);
          else commands.run(action, selected, here, to);
        }}
        onDropFiles={drop}
        onDragEnd={() => setDragging(false)}
        empty={empty}
        more={!!cursor}
      />
      {error && (
        <p className="files-warning" role="alert">
          {error}
        </p>
      )}
      {cursor && (
        <div className="files-more-pages">
          <Button loading={loading} onClick={() => void more()}>
            Load more
          </Button>
        </div>
      )}
      {dragging && (
        <div className="files-drop-hint" role="status">
          <Upload size={32} />
          {at.folder||(!personal&&home!=="private") ? <>
             Drop to review the upload
             <small>{label} · Check who has access or choose {personal?"My files":"Only me"}</small>
          </>:<>Drop to upload to {label}<small>{personal ? personalAudience : "Private unless you share"}</small></>}
        </div>
      )}
    </div>
  );
}
