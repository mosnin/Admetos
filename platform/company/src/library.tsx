import { ChevronRight, Clock, Star, Users, WorkspaceHardDrive } from "../../apps/web/.apollo/build/controls";
import { FileArt } from "../../apps/web/src/components/file-art";
import { displayBytes } from "../../apps/web/src/pages/files/formats";
import { allocation } from "../../apps/web/src/pages/files/storage-allocation";
import { StorageMeter } from "../../apps/web/src/pages/files/storage-meter";
import type { Cloud } from "./model";

export function WorkspaceLibrary({ data, library }: {
  data: Cloud["files"];
  library: (query?: Record<string, string>) => string;
}) {
  const usage = data?.usage;
  const balance = usage && allocation(usage);
  const recent = data?.recent;
  return (
    <section className="cloud-library" aria-label="Workspace files">
      <div className="cloud-recent">
        <a className="cloud-library-title" href={library({ view: "recent" })}>
          {recent?.length ? "Recent files" : "Files"} <ChevronRight size={15} />
        </a>
        <div className="cloud-library-links">
          {recent?.length ? recent.map(file =>
            <a key={file.urn} href={library({ item: file.urn })} title={file.name}>
              <FileArt name={file.name} size={30} />
              <span><bdi>{file.name}</bdi><small>{displayBytes(file.bytes)}</small></span>
            </a>
          ) : <>
            <a href={library({ view: "recent" })}><Clock size={18} />Recent</a>
            <a href={library({ view: "starred" })}><Star size={18} />Starred</a>
            <a href={library({ view: "shared" })}><Users size={18} />Shared with me</a>
          </>}
        </div>
      </div>
      <a className="cloud-storage" href={library({ view: "storage" })}>
        <span className="cloud-library-title"><WorkspaceHardDrive size={17} />Storage <ChevronRight size={15} /></span>
        {usage && balance ? <>
          <span>{displayBytes(usage.bytes)} of {displayBytes(usage.quota)} used</span>
          <StorageMeter value={balance} />
          <small>
            {usage.reservedBytes > 0 ? displayBytes(usage.reservedBytes) + " reserved · " : ""}
            {balance.status === "held" ? "Uploads paused" : balance.status === "full" ? "Storage full" :
              "Up to " + displayBytes(Math.min(balance.writable, usage.maxFileBytes)) + " per file"}
          </small>
        </> : <span>View usage and upload limits</span>}
      </a>
    </section>
  );
}
