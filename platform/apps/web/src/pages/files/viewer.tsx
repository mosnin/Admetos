import { Cloud as JigCloud, ExternalLink as JigExternalLink, Lock as JigLock } from "@orbit/core/icons";
import { IconAction, RowAction } from "../../components/actions";
import { OpenWith, OpenedActionNotice, type OpenedAction } from "./open-with";
import { lazy,Suspense,useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { sourcePosition } from "./citation";
import { ProtectedPreview, DeliveryNotice, PrintPreview } from "./delivery";
import { type DriveFileDetail, type DriveItem } from "../../client/types";
import { Discussion, PresenceStack } from "../../components/collab";
import { Menu } from "../../components/data";
import { Load } from "../../components/load";
import { Button, IconButton, Modal } from "../../components/ui";
import { ChevronLeft, ChevronRight, X as Dismiss } from "@orbit/core/icons";
import { FileArt } from "../../components/file-art";
import { useClient } from "../../lib/data";
import { useReaderSource } from "./reader-source";
import { photos, type Reel } from "./photo-model";
import { checkArchive } from "./archive-access";
import { appName, stamp } from "../../lib/format";
import { type UploadTarget, uploadFile } from "../../lib/upload";
import { allowed } from "./team-rights";
import { Author } from "./actions/author";
import { failed } from "./actions/feedback";
import { fileSubject } from "./actions/thread";
import { History } from "./actions/history";
import { Shares } from "./actions/shares";
import type { Draft } from "./draft";
import { displayBytes, extension, fileLink, format } from "./formats";
import type { ArchiveDestination } from "./unpack";
import { Preview } from "./preview";
import { AskForAccess } from "./request-access";
import { GuestNotes } from "./invitations";
import { IndexDetails } from "./inspection";
import { FileIntegrity } from "./verify-file";
import { useOfflinePanel } from "./offline";
import { AccessLine } from "./access";
import { FilesWindow } from "./window";
import { useReview } from "./review";
import { FileReview } from "../../lib/file-review";
import { useShell } from "../../shell";
import { ProductOrigin } from "./file-origin";
import { linkPath } from "./attachments";
import { SymbolIcon } from "./symbol";
import { DocumentRecords } from "./records";
import { RevisionPanel, useRevisionControls } from "./approvals";
import { useDesktopCheckout, type CheckIn } from "./checkout";
import { DesktopIssue } from "./checkout-disk";
import { ClientError } from "../../client/port";
import { ChangeNote, CompareVersions, Suggestions } from "./file-changes";
import { compareLimit } from "./comparison";
import { StorageAndRetention, ReleaseEstimate } from "./version-storage";

const Encryption=lazy(()=>import("./encryption"));
const PhotoShow = lazy(() => import("./photos"));

interface Props {
  thumbnails?: boolean;
  destination: ArchiveDestination;
  choose?: (item: DriveItem) => void;
  id: string;
  gallery: DriveItem[];
  initialVersion?: string;
  review?: import("./intake").Review;
  details: boolean;
  personal: boolean;
  tick: number;
  onClose: () => void;
  onStep: (item: DriveItem) => void;
  onShare: (item: DriveItem) => void;
  onEdit: (draft: Draft) => void;
  onStructured: (item: DriveItem) => void;
  onMarkup?: (request: import("./pdf-editor").MarkupRequest) => void;
  onChange: () => void;
}

export function Viewer(props: Props) {
  const { viewer } = useShell();
  const { id, onClose, gallery, onStep, tick } = props;
  const offline = useOfflinePanel();
  const client = useClient();
  const resource = useReaderSource(id,tick);
  const controls = useRevisionControls(id, resource.data?.external ? undefined : resource.data?.item.versionId, tick);
  const visited = useRef<string | null>(null);
  const [details, setDetails] = useState(props.details);
  const [show, present] = useState<Reel>();
  const launch = useRef<HTMLButtonElement>(null);
  const stop = () => {
    present(undefined);
    requestAnimationFrame(() => (launch.current ?? document.querySelector<HTMLElement>(".files-viewer .files-window-head button"))?.focus());
  };
  const [pending, setPending] = useState(false);
  const [version, setVersion] = useState<string | undefined>(props.initialVersion);
  const [appAction, setAppAction] = useState<OpenedAction>();
  useEffect(() => setAppAction(undefined), [id]);
  useEffect(() => setVersion(props.initialVersion), [props.initialVersion]);
  const missing = version && resource.data && !resource.data.versions.some((v) => v.id === version);
  const historical = resource.data?.versions.find((v) => v.id === version && !v.current);
  const denied = resource.data?.delivery?.denied ?? [];
  const protectedFile = denied.includes("download");
  const reel = useMemo(() => {
    if (!resource.data || resource.error || missing || historical || protectedFile || resource.data.external) return;
    return photos({ ...resource.data.item, mediaType: resource.data.mediaType }, gallery);
  }, [resource.data, resource.error, missing, historical, protectedFile, gallery]);
  const index = gallery.findIndex((item) => item.id === id);
  const title = (!resource.error && (resource.data?.item.name || gallery[index]?.name)) || "File preview";
  const position = index >= 0 && gallery.length > 1 ? (index + 1) + " of " + gallery.length : "";
  const previous = gallery[index - 1];
  const next = index < 0 ? undefined : gallery[index + 1];
  useEffect(() => {
    const latest = resource.data?.item.versionId;
    if (
      resource.status === "ready" &&
      !resource.error &&
      !missing &&
      !historical &&
      !resource.data.external &&
      latest &&
      visited.current !== latest
    ) {
      visited.current = latest;
      void client.files({ op: "seen", id, version: latest }).catch(() => undefined);
    }
  }, [resource.status, resource.error, resource.data, historical, missing, id, client]);
  return (
    <FilesWindow title={position ? title + ", " + position : title} onClose={() => !pending && onClose()}>
      <div
        className="files-viewer"
        data-no-copy={denied.includes("copy")}
        data-no-print={denied.includes("print")}
        onCopy={(e) => {
          if (denied.includes("copy") && (e.target as Element).closest(".files-stage")) e.preventDefault();
        }}
        onKeyDown={(e) => {
          if (pending || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || e.defaultPrevented) return;
          if (
            (e.target as Element).closest(
              "textarea,input,select,audio,video,[contenteditable=true],[role=menu],.files-side,.files-sheet,.files-zip,.files-reader-body,.t-modal",
            )
          )
            return;
          const step = e.key === "ArrowLeft" ? previous : e.key === "ArrowRight" ? next : null;
          if (step) {
            e.preventDefault();
            onStep(step);
          }
        }}
      >
        <header className="files-window-head">
          <IconButton icon={Dismiss} label="Close preview" onClick={onClose} title="Close (Esc)" disabled={pending} />
          {!resource.error && resource.data && <FileArt name={title} size={26} />}
          <h2 title={resource.error ? undefined : title}>{title}</h2>
          {resource.data && !resource.error && !missing && (
            <>
              {!resource.data.external && <PresenceStack subject={{ kind: "file", id, title: resource.data.item.name }} />}
              <div className="files-head-actions">
                {!denied.includes("apps") && !resource.data.external && !historical && props.choose && resource.data.item.versionId && (
                  <Button size="sm" variant="primary" onClick={() => props.choose?.(resource.data!.item)}>
                    Choose file
                  </Button>
                )}
                {!resource.data.external &&
                  !historical &&
                  !pending &&
                  !resource.data.item.readOnly &&
                  !protectedFile && resource.data.mediaType!=="application/x-age" &&
                  !controls.blocked &&
                  resource.data.item.app === "drive" &&
                  !!resource.data.item.versionId &&
                  (resource.data.item.sizeBytes ?? 0) <= 24 * 1024 * 1024 &&
                  /^(xlsx|docx|pptx)$/.test(extension(resource.data.item.name)) && (
                    <Button size="sm" title="Edit in Files. Uploaded Office files support changes to simple text or values." onClick={() => props.onStructured(resource.data!.item)}>
                      {extension(resource.data.item.name) === "xlsx"
                        ? "Edit workbook"
                        : extension(resource.data.item.name) === "pptx"
                          ? "Edit slides"
                          : "Edit document"}
                    </Button>
                  )}
                {!denied.includes("apps") && !resource.data.external && !historical && (
                  <OpenWith key={id + (resource.data.item.versionId ?? "")} item={resource.data.item} changed={props.onChange} opened={setAppAction}/>
                )}
                {offline &&
                  !denied.includes("offline") &&
                  !props.choose &&
                  !resource.data.external &&
                  !historical &&
                  !resource.data.item.limited &&
                  resource.data.item.app === "drive" && (
                    <IconAction
                      className="files-glyph"
                      type="button"
                      title={offline.has(id) ? "Open offline copy" : "Make available offline"}
                      aria-label={offline.has(id) ? "Open offline copy" : "Make available offline"}
                      onClick={() => (offline.has(id) ? offline.view(id) : offline.open(resource.data!.item))}
                    >
                      <JigCloud aria-hidden size={18} />
                    </IconAction>
                  )}
                {viewer && !resource.data.external && (
                  <a
                    className="files-link"
                    aria-label="Open in new tab"
                    title="Open in new tab"
                    target="_blank"
                    rel="noopener noreferrer"
                    href={linkPath({ id, workspace: viewer.workspace.id, version: version ?? resource.data.item.versionId })}
                  >
                    <JigExternalLink aria-hidden size={17} />
                  </a>
                )}
                {!resource.data.external && !historical && allowed(resource.data.item,"share") && (
                  <Button size="sm" onClick={() => props.onShare(resource.data!.item)}>
                    Share
                  </Button>
                )}
                {!denied.includes("print") && resource.data.mediaType!=="application/x-age" && !historical && !/^(audio|video)\//.test(resource.data.mediaType) && (
                  <PrintPreview item={resource.data.item} />
                )}
                {!protectedFile && (
                  <a
                    className="files-link"
                    aria-label={historical ? "Download v" + historical.version : "Download"}
                    download={resource.data.item.name}
                    href={client.driveContentUrl(id, { version: historical?.id ?? resource.data.item.versionId, download: true })}
                  >
                    <span aria-hidden="true">{historical ? "Download v" + historical.version : "Download"}</span>
                  </a>
                )}
                <Button size="sm" variant={details ? "primary" : "secondary"} aria-pressed={details} onClick={() => setDetails(!details)}>
                  Details
                </Button>
              </div>
            </>
          )}
        </header>
        {appAction?.file === id && !resource.error && resource.data && !missing && !historical &&
          !resource.data.external && !denied.includes("apps") && (
            <OpenedActionNotice key={appAction.grant} action={appAction} file={resource.data}
              dismiss={() => setAppAction(undefined)} changed={props.onChange} previous={setVersion} />
        )}
        {resource.status === "error" && (resource.error.code === "not_found" || resource.error.code === "forbidden") ? (
          <AskForAccess id={id} refresh={resource.reload} />
        ) : missing ? (
          <div className="files-message" role="alert">
            This saved version is unavailable.
            <Button onClick={() => setVersion(undefined)}>Open latest version</Button>
          </div>
        ) : resource.error && resource.status === "ready" ? (
          <div className="files-message" role="alert">
            Can’t verify access. <Button onClick={resource.reload}>Retry</Button>
          </div>
        ) : (
          <Load r={resource} rows={5}>
            {(file) => (
              <Versions
                {...props}
                file={file}
                controls={controls}
                version={version}
                setVersion={setVersion}
                details={details}
                toggle={() => setDetails(!details)}
                busy={pending}
                setBusy={setPending}
              />
            )}
          </Load>
        )}
        {(position || reel) && (
          <div className="files-gallery">
            {position && <>
              <IconButton icon={ChevronLeft} disabled={!previous || pending} label="Previous file" onClick={() => previous && onStep(previous)} />
              <span className="tabular" aria-live="polite">{position}</span>
              <IconButton icon={ChevronRight} disabled={!next || pending} label="Next file" onClick={() => next && onStep(next)} />
            </>}
            {reel && (
              <RowAction type="button" ref={launch} className="files-start-show" disabled={pending}
                aria-label={reel.images.length>1?"Start slideshow":"Expand photo"}
                title={reel.images.length>1?"Play the photos in this view":"View photo"}
                onClick={()=>present(reel)}>
                <SymbolIcon name={reel.images.length>1?"play":"expand"} size={16}/>
                {reel.images.length>1?"Slideshow":"Expand"}
              </RowAction>
            )}
          </div>
        )}
      </div>
      {show && <Suspense fallback={<p role="status">Opening photos…</p>}>
        <PhotoShow reel={show} close={stop} tick={tick} thumbnails={props.thumbnails??true}
          open={item=>{if(item.id===id)stop();else onStep(item)}}/>
      </Suspense>}
    </FilesWindow>
  );
}

function Versions({
  choose, controls,
  review,
  file,
  destination,
  details,
  toggle,
  personal,
  onChange,
  onEdit,
  onStructured,
  onMarkup,
  busy,
  setBusy,
  version,
  setVersion,
}: Props & {
  controls: ReturnType<typeof useRevisionControls>;
  version: string | undefined;
  setVersion: (id: string | undefined) => void;
  file: DriveFileDetail;
  toggle: () => void;
  busy: boolean;
  setBusy: (b: boolean) => void;
}) {
  const client = useClient();
  const { viewer } = useShell();
  const picker = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [extract, setExtract] = useState<{ entry: File; source: DriveItem } | null>(null);
  const [confirm, setConfirm] = useState<{ one: DriveFileDetail["versions"][number]; op: "release" | "delete" }>();
  const [restoring, setRestoring] = useState<string>();
  const [conflict, setConflict] = useState<File>();
  const [checkIn,reviewLocal]=useState<CheckIn>();
  const [compare, showCompare] = useState(false);
  const [note, annotate] = useState<DriveFileDetail["versions"][number]>();
  const [usage, showUsage] = useState<DriveFileDetail["versions"][number]>();
  const v = file.versions.find((v) => v.id === version) ?? file.versions.find((v) => v.current);
  const [query]=useSearchParams();
  const textLocation=useMemo(()=>sourcePosition(query,file.external?undefined:v?.id)?.location,[query,file.external,v?.id]);
  const item: DriveItem = {
    ...file.item,
    textLocation,
    mediaType: v?.mediaType ?? file.mediaType,
    versionId: v?.id ?? file.item.versionId,
    sizeBytes: v?.bytes ?? file.item.sizeBytes,
  };
  const current = v?.current !== false;
  const versions = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (details && version && !current) {
      versions.current?.querySelector('button[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" });
    }
  }, [details, version, current]);
  const annotations = useReview(file, v?.id, setVersion, details, toggle, setError);
  const writable = !item.readOnly;
  const canOpen = !file.delivery?.denied.includes("download");
  const canCopy = !file.delivery?.denied.includes("copy");
  const [privateFile,encrypt]=useState<DriveItem>();
  const canSeal=canOpen&&canCopy&&!file.delivery?.denied.includes("offline")&&!choose&&!file.external&&!item.trashedAt&&item.app==="drive"&&!!item.versionId;
  const staleCopy = !!extract && (extract.source.versionId !== item.versionId || !canOpen || !canCopy);
  const editable = writable && !controls.blocked && canOpen;
  const checkout = controls.lock?.mode === "checkout" && controls.lock.mine;
  const desktop=useDesktopCheckout({
    id:item.id, name:item.name, version:v, token:controls.lock?.token, busy, review:reviewLocal,
    enabled:!!checkout&&current&&editable&&canSeal,
  });
  const action = async (what: string, work: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    setMessage("");
    setError("");
    try {
      await work();
      if (done) setMessage(done);
      onChange();
    } catch (e) {
      setError(e instanceof DesktopIssue?e.message:failed(e, what));
    } finally {
      setBusy(false);
    }
  };
  const save = async (source: File, replacing: boolean, checkedOut?:CheckIn) => {
    // An extracted copy goes only to the viewer's own space, including for shared ZIPs.
    const target: UploadTarget = replacing
      ? { folder: item.folder ?? null, replace: item.id, baseVersionId: checkedOut?.base??file.item.versionId,
          ...(checkedOut?{checkoutToken:checkedOut.token}:{}), ...(viewer ? {actor:{workspace:viewer.workspace.id,person:viewer.person.id}}:{}) }
      : { folder: null, space: personal ? "workspace" : "private" };
    let checked;
    try {
      checked = review ? await review(source, target) : { file: source, target };
      if (!checked) return;
    } catch {
      setError("Couldn’t check storage or access.");
      return;
    }
    const upload = checked;
    let handle: string | undefined;
    await action(
      "Saving",
      async () => {
        try {
          // The permission can change with the confirmation or intake
          // review still open. Recheck before submitting the first byte.
          if (extract && source === extract.entry) {
            // Keep the revision captured at selection even if a realtime
            // update replaced the original during a confirmation dialog.
            if (staleCopy) throw new ClientError("forbidden");
            await checkArchive(client, extract.source, true);
          }
          if(checkedOut){
            const latest=await client.files({op:"approvals",id:item.id});
            if(latest.version!==checkedOut.base||latest.lock?.token!==checkedOut.token||!latest.lock.mine||!latest.writable){
              setConflict(source);
              throw new Error("Check-out changed");
            }
            if(checkedOut.handle){
              const updated=await checkedOut.handle.getFile();
              if(updated.size!==source.size||updated.lastModified!==source.lastModified||updated.name!==source.name){
                throw new DesktopIssue("The local file changed after review. Review local changes again to check in the latest edits.");
              }
            }
          }
          await uploadFile(client, upload.file, upload.target, {
            onHandle: (h) => {
              handle = h;
            },
            onProgress: (n) => setMessage("Uploaded " + displayBytes(n) + " of " + displayBytes(source.size)),
          });
          setVersion(undefined);
          setConflict(undefined);
        } catch (e) {
          if (replacing && !file.external && e instanceof ClientError && e.code === "conflict") setConflict(source);
          if (handle) void client.driveAbortUpload(handle).catch(() => undefined);
          setMessage("");
          throw e;
        }
      },
      replacing ? "New version saved." : "Saved " + source.name + (personal ? " in My files." : " in Only me."),
    );
  };
  return (
    <>
      {error && (
        <div className="files-warning" role="alert">
          {error}
          {conflict && (
            <>
              <span> The file changed or is locked. Your local file is still available.</span>{" "}
              {canCopy&&<Button size="sm" onClick={() => void save(conflict, false)}>
                Save a separate copy
              </Button>}
            </>
          )}
        </div>
      )}
      {!file.external && current && !details && (controls.lock || controls.data?.requests.some((r) => r.mayVote)) && (
        <div className="files-notice" role="status">
          {controls.lock
            ? (controls.lock.mode === "freeze" ? "Locked" : checkout ? "Checked out by you" : "Checked out") + " · " + controls.lock.reason
            : "A review needs your decision."}
          <Button size="sm" onClick={toggle}>
            View details
          </Button>
        </div>
      )}
      {(message || busy) && (
        <div className="files-notice" role="status">
          {message || "Saving…"}
          {!busy && (
            <RowAction aria-label="Dismiss message" onClick={() => setMessage("")}>
              ×
            </RowAction>
          )}
        </div>
      )}
      {!current && (
        <div className="files-notice">
          Viewing version {v?.version}
          <Button size="sm" onClick={() => setVersion(undefined)}>
            Back to current
          </Button>
        </div>
      )}
      <DeliveryNotice flags={file.delivery} />
      <FileReview.Provider value={annotations}>
        <div className="files-view-body" data-details={details}>
          <div className="files-stage">
            {!canOpen && item.versionId ? (
              <ProtectedPreview id={item.id} version={item.versionId} current={current} />
            ) : item.mediaType==="application/x-age" ? (
              <div className="files-message"><JigLock aria-hidden size={34}/><h3>Encrypted file</h3>
              <p>Only a matching private age key can open this version. Scans cover the encrypted envelope only.</p>
              {canSeal?<Button onClick={()=>encrypt(item)}>Open with key</Button>:<p>To open on this device, download the file if allowed and use age.</p>}</div>
            ) : (
              <Preview
                key={item.versionId ?? item.id}
                item={item}
                personal={!file.external}
                workspace={viewer?.workspace.id}
                refresh={onChange}
                onMarkup={
                  onMarkup && !choose && !file.external && editable && current && item.versionId && !item.trashedAt && !busy && item.app === "drive"
                    ? (page, turn) => onMarkup({item, page, turn, canCopy})
                    : undefined
                }
                onFill={
                  !file.external && editable && current && item.versionId && !busy && item.app === "drive" ? () => onStructured(item) : undefined
                }
                allowCopy={canCopy}
                onEdit={
                  editable && current && item.versionId && !busy && (canCopy || format(item).reader !== "office")
                    ? (draft) => {
                        if (draft.imported) {
                          if (!canCopy || !item.versionId) return;
                          onEdit({ ...draft, derived: { file: item.id, version: item.versionId } });
                        } else onEdit(draft);
                      }
                    : undefined
                }
                onExtract={busy || !canCopy ? undefined : (entry) => setExtract({ entry, source: item })}
                destination={busy || !canCopy ? undefined : destination}
              />
            )}
          </div>
          {details && <aside className="files-side" aria-label="File details">
            <div className="files-side-heading">
              <h3>File details</h3>
              <IconAction className="files-glyph" aria-label="Hide details" onClick={toggle}>
                ×
              </IconAction>
            </div>
            <dl>
              <dt>Type</dt>
              <dd>{format(item).label}</dd>
              <dt>Size</dt>
              <dd>{displayBytes(item.sizeBytes ?? 0)}</dd>
              <dt>Product</dt>
              <dd>{appName(item.app)}</dd>
              <dt>Added by</dt>
              <dd>
                <Author d={item} />
              </dd>
              <dt>{current ? "Modified" : "Version saved"}</dt>
              <dd>{stamp(current ? file.item.updatedAt : v!.at)}</dd>
              {details&&!file.external&&item.app==="drive"&&item.versionId&&<ProductOrigin id={item.id} version={item.versionId}/>}
              {!file.external && current && details && <IndexDetails item={item} />}
              {canSeal && <FileIntegrity item={item} />}
              <dt>Access</dt>
              <dd>
                {file.external ? (
                  <span>
                    {file.external.role} · {file.external.sender} · Until {stamp(file.external.expiresAt)}
                  </span>
                ) : (
                  <AccessLine id={item.id} />
                )}
              </dd>
            </dl>
            {details&&canSeal&&item.mediaType!=="application/x-age"&&<Button size="sm" onClick={()=>encrypt(item)}><JigLock aria-hidden size={15}/>Make encrypted copy</Button>}
            {!file.external && details && (
              <RevisionPanel
                key={file.item.versionId}
                id={item.id}
                controls={controls}
                active={item.versionId}
                version={file.versions.find((x) => x.current)?.version ?? 1}
                personal={personal}
                modified={file.item.updatedAt}
                canDownload={canOpen}
                desktop={desktop}
                refresh={onChange}
                open={(id) => {
                  if (file.versions.some((one) => one.id === id)) setVersion(id);
                  else setError("This version is no longer available.");
                }}
              />
            )}
            {details&&!file.external&&!item.trashedAt&&item.app==="drive"&&<DocumentRecords key={"records:"+file.item.id} file={file} active={item.versionId} refresh={onChange} canDownload={canOpen} />}
            <section>
              <div className="files-side-heading">
                <h3>Versions</h3>
                {editable && current && (
                  <Button size="sm" disabled={busy} onClick={() => picker.current?.click()}>
                    {checkout ? "Check in new version" : "New version"}
                  </Button>
                )}
              </div>
              <input
                type="file"
                hidden
                ref={picker}
                aria-label="Choose a new version"
                onChange={(e) => {
                  const f = e.currentTarget.files?.[0];
                  e.currentTarget.value = "";
                  if (f && checkout && controls.lock && v) reviewLocal({local:f,token:controls.lock.token,base:v.id,number:v.version,at:v.at});
                  else if (f) void save(f, true);
                }}
              />
              <p className="files-version-note">
                Files keeps the newest 50 versions. Retained versions also use storage until released or deleted with the file.
              </p>
              {!file.external && details && v && (
                <div className="files-approval-actions">
                  {canOpen && file.versions.length > 1 && compareLimit(item) > 0 && (
                    <Button size="sm" onClick={() => showCompare(true)}>
                      Compare versions
                    </Button>
                  )}
                  {/\.(txt|md|markdown|mdown|mdx|rst|log)$/i.test(item.name) && v.bytes <= 512 * 1024 && (
                    <Suggestions
                      key={v.id}
                      file={file}
                      v={v}
                      locked={controls.blocked}
                      refresh={() => {
                        setVersion(undefined);
                        onChange();
                      }}
                    />
                  )}
                </div>
              )}
              <ul className="files-versions" ref={versions}>
                {file.versions.map((one) => (
                  <li key={one.id}>
                    <RowAction
                      disabled={busy}
                      aria-pressed={one.id === v?.id}
                      onClick={() => {
                        setVersion(one.current ? undefined : one.id);
                        if (window.matchMedia("(max-width: 720px)").matches) toggle();
                      }}
                    >
                      Version {one.version}
                      {one.current ? " · Current" : ""}
                      {one.retained ? " · Kept" : ""}
                      {one.retained?.forApp && <small>For {appName(one.retained.forApp)}</small>}
                      {one.retained?.until && (
                        <small>
                          {one.retained.undo ? "Batch undo" : "Kept"} until {stamp(one.retained.until)}
                        </small>
                      )}
                      {one.retained?.reason && <small>{one.retained.reason}</small>}
                      <small>
                        {stamp(one.at)} · {displayBytes(one.bytes)}
                        {one.editor && " · " + one.editor}
                      </small>
                      {one.note?.text && <span className="files-version-summary">{one.note.text}</span>}
                    </RowAction>
                    <Menu
                      label={"Actions for version " + one.version}
                      items={[
                        ...(!file.external && writable ? [{ label: "Storage and retention", onSelect: () => showUsage(one) }] : []),
                        ...(one.note?.editable
                          ? [{ label: one.note.text ? "Edit change note" : "Add change note", onSelect: () => annotate(one) }]
                          : []),
                        {
                          label: "Copy link to version",
                          onSelect: () =>
                            void action(
                              "Copying link",
                              async () => {
                                const url = new URL(fileLink(item), location.origin);
                                url.searchParams.set("version", one.id);
                                if (viewer) url.searchParams.set("workspace",viewer.workspace.id);
                                await navigator.clipboard.writeText(url.toString());
                              },
                              "Link copied. Access is unchanged.",
                            ),
                        },
                        ...(!file.external && !one.retained && writable
                          ? [
                              {
                                label: "Keep this version",
                                onSelect: () =>
                                  void action("Keeping version", () => client.driveVersionAction(item.id, one.id, "keep"), "Version kept."),
                              },
                            ]
                          : []),
                        ...(one.retained?.canRelease ? [{ label: "Release version", onSelect: () => setConfirm({ one, op: "release" }) }] : []),
                        ...(one.removable ? [{ label: "Delete version", danger: true, onSelect: () => setConfirm({ one, op: "delete" }) }] : []),
                      ]}
                      trigger={({ open, toggle, ref }) => (
                        <IconAction
                          ref={ref}
                          className="files-glyph"
                          aria-expanded={open}
                          disabled={busy}
                          aria-label={"Actions for version " + one.version}
                          onClick={toggle}
                        >
                          …
                        </IconAction>
                      )}
                    />
                    {!one.current && writable && !controls.lock && (
                      <Button size="sm" disabled={busy} variant="ghost" onClick={() => setRestoring(one.id)}>
                        Restore
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </section>
            {!file.external && (
              <section>
                <h3>Shared with</h3>
                {file.shares.length ? (
                  <Shares
                    id={item.id}
                    reload={allowed(item,"share") ? onChange : undefined}
                    shares={file.shares}
                    onRemove={allowed(item,"share") && !busy ? (s) => void action("Removing access", () => client.driveUnshare(s.id)) : undefined}
                  />
                ) : (
                  <p>Access follows the containing folder and space.</p>
                )}
              </section>
            )}
            {details && file.external && item.versionId && (
              <GuestNotes id={file.external.invitation} file={item.id} version={item.versionId} writable={file.external.role !== "viewer"} />
            )}
            {!file.external && details && (
              <>
                <History target={item.id} />
                <Discussion subject={fileSubject({ ...file, versions: file.versions.map((one) => ({ ...one, current: one.id === v?.id })) })} />
              </>
            )}
          </aside>}
        </div>
      </FileReview.Provider>
      {privateFile&&<Suspense fallback={<p role="status">Opening local encryption…</p>}><Encryption key={privateFile.versionId} cloud={privateFile} saved={onChange} close={()=>encrypt(undefined)}/></Suspense>}
      {compare && v && file.versions.length > 1 && <CompareVersions file={file} active={v} close={() => showCompare(false)} />}
      {note && <ChangeNote file={file.item.id} version={note} close={() => annotate(undefined)} refresh={onChange} />}
      {checkIn&&<Modal open title="Review check-in" onClose={()=>reviewLocal(undefined)} footer={<div className="files-approval-actions">
        <Button onClick={()=>reviewLocal(undefined)}>Cancel</Button>
        {canCopy&&<Button onClick={()=>{reviewLocal(undefined);void save(checkIn.local,false)}}>Save a separate copy</Button>}
        <Button variant="primary" disabled={!checkout||controls.lock?.token!==checkIn.token||file.item.versionId!==checkIn.base||controls.stale||!editable} onClick={()=>{reviewLocal(undefined);void save(checkIn.local,true,checkIn)}}>Check in changes</Button>
      </div>}>
        <div className="files-intake">
          <strong>{item.name} · v{checkIn.number}</strong>
          <p>Version saved {new Date(checkIn.at).toLocaleString()}. A new version keeps the same audience and ends your check-out.</p>
          <strong>{checkIn.local.name} · {displayBytes(checkIn.local.size)}</strong>
          <p>Local file modified {new Date(checkIn.local.lastModified).toLocaleString()}.</p>
          {checkIn.local.lastModified<Date.parse(checkIn.at)&&<p role="alert">The local file is older than your checked-out version. Check that it includes the latest changes.</p>}
          {(!checkout||controls.lock?.token!==checkIn.token||file.item.versionId!==checkIn.base||controls.stale||!editable)&&<p role="alert">The check-out or file changed. Close and refresh before checking in.</p>}
          {canCopy&&<p>Save a separate copy to {personal?"My files":"Only me"} to keep both files and leave check-out unchanged.</p>}
        </div>
      </Modal>}
      {usage && <StorageAndRetention id={file.item.id} version={usage} close={() => showUsage(undefined)} refresh={onChange} />}
      <Modal
        open={!!extract}
        title="Save a copy"
        onClose={() => setExtract(null)}
        footer={
          <>
            <Button onClick={() => setExtract(null)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={staleCopy}
              onClick={() => {
                if (extract && !staleCopy) void save(extract.entry, false);
                setExtract(null);
              }}
            >
              Save copy
            </Button>
          </>
        }
      >
        {staleCopy ? (
          <p role="alert">The source or your access changed. Close this dialog and reopen the file to choose a copy.</p>
        ) : (
          <>Save {extract?.entry.name} to {personal ? "My files" : "Only me"}?</>
        )}
      </Modal>
      {confirm && (
        <Modal
          open
          onClose={() => setConfirm(undefined)}
          title={(confirm.op === "delete" ? "Delete" : "Release") + " version " + confirm.one.version + "?"}
          footer={
            <>
              <Button onClick={() => setConfirm(undefined)}>Cancel</Button>
              <Button
                variant="danger"
                onClick={() => {
                  const { op, one } = confirm;
                  setConfirm(undefined);
                  void action(
                    "Updating version",
                    async () => {
                      await client.driveVersionAction(item.id, one.id, op);
                      if (version === one.id) setVersion(undefined);
                    },
                    op === "delete" ? "Version deleted." : "Version released.",
                  );
                }}
              >
                {confirm.op === "delete" ? "Delete version" : "Release version"}
              </Button>
            </>
          }
        >
          <ReleaseEstimate id={file.item.id} version={confirm.one} />
          {confirm.op === "delete"
            ? "This permanently removes the saved version."
            : "The regular history limit will apply again. An older version may be removed immediately."}{" "}
          Links and attachments to this version may stop working.
        </Modal>
      )}
      <Modal
        open={!!restoring}
        title="Restore version"
        onClose={() => setRestoring(undefined)}
        footer={
          <>
            <Button onClick={() => setRestoring(undefined)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() => {
                if (restoring)
                  void action(
                    "Restoring the version",
                    async () => {
                      await client.driveRestoreVersion(item.id, restoring);
                      setVersion(undefined);
                    },
                    "Version restored.",
                  );
                setRestoring(undefined);
              }}
            >
              Restore
            </Button>
          </>
        }
      >
        This version will become current. The previous version will stay in history.
      </Modal>
    </>
  );
}
