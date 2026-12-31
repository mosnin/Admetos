import { useRef, useState } from "react";
import { Link } from "react-router";
import { ChevronRight, Lock, Skeleton, Upload, WorkspaceHardDrive } from "../../.apollo/build/controls";
import { useResource } from "../lib/data";
import { sourceFiles } from "../lib/file-drop";
import { useShell } from "../lib/shell-context";
import { displayBytes, fileLink } from "../pages/files/formats";
import { useIntake } from "../pages/files/intake";
import { allocation } from "../pages/files/storage-allocation";
import { StorageMeter } from "../pages/files/storage-meter";
import { FileArt, FolderArt } from "./file-art";
import { useUploads } from "./file-transfers";
import { Button, buttonCls, ErrorText } from "./ui";
import "./workspace-files.css";

/** Files on Home uses the current account, storage budget and transfer queue.
 * In a team workspace, quick uploads always go to the person's private root. */
export function WorkspaceFiles() {
  const { viewer } = useShell();
  const input = useRef<HTMLInputElement>(null);
  const [error, report] = useState<string | null>(null);
  const usage = useResource("home:usage", (c) => c.driveUsage(), "fresh");
  const recent = useResource("home:recent-files", (c) => c.drive({ view: "recent" }), "fresh");
  const refresh = () => { usage.reload(); recent.reload(); };
  const queue = useUploads(refresh, report, usage.data?.maxFileBytes);
  const { uploads, dialog, checking } = useIntake(queue, report, usage.data);
  const balance = usage.data && allocation(usage.data);
  const items = recent.data?.items.slice(0, 4);
  const personal = !!viewer?.workspace.personal;
  return (
    <section className="workspace-files" aria-label="Files">
      <div className="workspace-files-main">
        <div className="workspace-files-head">
          <h2><Link to="/files">Files <ChevronRight size={16} /></Link></h2>
          <div>
            <input hidden ref={input} type="file" multiple aria-label="Upload to my files"
              onChange={(event) => {
                const files = Array.from(event.currentTarget.files ?? []);
                event.currentTarget.value = "";
                if (!files.length) return;
                report(null);
                uploads.add(sourceFiles(files), { space: personal ? "workspace" : "private", folder: null });
              }} />
            <Button size="sm" disabled={!viewer || !balance?.writable || checking} onClick={() => input.current?.click()}>
              <Upload size={15} /> Upload
            </Button>
            <Link to="/files" className={buttonCls("primary", "sm")}>Open Files</Link>
          </div>
        </div>
        <ErrorText error={error} />
        {recent.status === "loading" ? <Skeleton height={80} radius={12} /> :
          recent.error ? (
            <p role="status">Recent files are unavailable. <Button size="sm" onClick={refresh}>Retry</Button></p>
          ) : items?.length ? (
            <div className="workspace-files-recent">
              {items.map((item) => (
                <Link key={item.id} to={fileLink(item)} title={item.name}>
                  {item.kind === "folder" ? <FolderArt /> : <FileArt name={item.name} size={29} />}
                  <span dir="auto">{item.name}</span>
                </Link>
              ))}
            </div>
          ) : (
            <div className="workspace-files-empty">
              <FolderArt />
              <p>Files you open across this workspace will appear here.</p>
            </div>
          )}
        <div className="workspace-files-links">
          <Link to="/files?view=recent">Recent</Link>
          <Link to="/files?view=shared">Shared with me</Link>
          <Link to="/files?view=starred">Starred</Link>
        </div>
      </div>
      <aside>
        <Link to="/files?view=storage"><WorkspaceHardDrive size={16} /> Storage <ChevronRight size={14} /></Link>
        {usage.data && balance ? <>
          <span>{displayBytes(usage.data.bytes)} of {displayBytes(usage.data.quota)} used</span>
          <StorageMeter value={balance} />
          {usage.data.reservedBytes ? <small>{displayBytes(usage.data.reservedBytes)} reserved</small> : null}
          {!balance.writable && <Link to="/files?view=storage">Manage storage to upload</Link>}
        </> : usage.error ? <Button size="sm" onClick={usage.reload}>Retry storage</Button> : <Skeleton height={18} />}
        <p><Lock size={14} /> Uploads here go to {personal ? "My files" : "Only me"}.</p>
      </aside>
      {dialog}
    </section>
  );
}
