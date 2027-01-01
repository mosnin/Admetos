import { InlineAction } from "../../components/actions";
import { Fragment, useEffect, useRef, useState, useEffectEvent } from "react";
import { createPortal } from "react-dom";
import type { FilesReplies } from "@admetos/contracts";
import type { FilesActor } from "../../client/port";
import type { DriveItem } from "../../client/types";
import { Button, Modal } from "../../components/ui";
import { useClient } from "../../lib/data";
import { downloadFolder, pickFolder, supportsFolders, savedPart } from "../../lib/transfer-folder";
import { useShell } from "../../shell";
import { displayBytes } from "./formats";
import { CheckedDownload, CopyDenied, CopyProblem, copyPicker, type CopyProgress } from "./checked-download";
import "./verify-file.css";

type Info = FilesReplies["verifyBytes"];
type Target = Pick<DriveItem, "name" | "id" | "mediaType"> & { versionId: string };
type Outcome = { kind: "match" | "different" | "damaged"; message: string; hash?: string };
type Operation = "local" | "stored" | "download" | "folder";
const pickerDenied = (e: unknown) => e instanceof DOMException && (e.name === "NotAllowedError" || e.name === "SecurityError");

const copyPhase = {
  receiving: "Downloading",
  paused: "Paused",
  interrupted: "Connection interrupted",
  committing: "Saving verified bytes",
  checking: "Checking saved copy",
};

export function FileIntegrity({ item, rows }: { item: DriveItem; rows?: boolean }) {
  const { viewer } = useShell();
  const [host, open] = useState<Element | null>(null);
  const Row = rows ? "div" : Fragment;
  if (!viewer || !item.versionId || item.app !== "drive" || item.kind === "folder" || item.trashedAt) return null;
  const actor = { person: viewer.person.id, workspace: viewer.workspace.id };
  return (
    <Row>
      <dt>Integrity</dt>
      <dd>
        <InlineAction type="button" className="files-link" onClick={(e) => open(e.currentTarget.closest(".files-panel") ?? document.body)}>
          Verify file
        </InlineAction>
        {host &&
          createPortal(
            <Verification
              key={[actor.workspace, actor.person, item.id, item.versionId].join("/")}
              actor={actor}
              target={{ ...item, versionId: item.versionId }}
              close={() => open(null)}
            />,
            host,
          )}
      </dd>
    </Row>
  );
}

function Verification({ target, actor, close }: { target: Target; actor: FilesActor; close: () => void }) {
  const client = useClient();
  const picker = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController | null>(null);
  const download = useRef<CheckedDownload | null>(null);
  const [copy, transfer] = useState<CopyProgress>();
  const [folder, selectFolder] = useState<FileSystemDirectoryHandle>();
  const [blocked, deny] = useState<"file" | "folder">();
  const savePicker = copyPicker(target.name);
  const saveButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (folder) saveButton.current?.focus();
  }, [folder]);
  const [info, update] = useState<Info>();
  const [busy, setBusy] = useState<Operation>();
  const [read, progress] = useState(0);
  const [error, fail] = useState("");
  const [outcome, publish] = useState<Outcome>();
  const [clipboard, notify] = useState("");
  const unavailable = "This version is unavailable or your permissions have changed. Reopen Files and check your access.";
  const check = (signal: AbortSignal) => client.files({ op: "verifyBytes", id: target.id, version: target.versionId, actor }, signal);
  function reset() {
    download.current?.cancel();
    download.current = null;
    transfer(undefined);
    active.current?.abort();
    active.current = null;
    progress(0);
    publish(undefined);
    setBusy(undefined);
    notify("");
    fail("");
  }
  const checkCurrent = useEffectEvent(check);
  useEffect(() => {
    function reload(event?: Event) {
      if (download.current && event?.type === "visibilitychange") {
        if (document.hidden) download.current.pause();
        return;
      }
      reset();
      selectFolder(undefined);
      update(undefined);
      if (document.hidden || event?.type === "pagehide") return;
      const request = (active.current = new AbortController());
      void checkCurrent(request.signal)
        .then((meta) => {
          if (request.signal.aborted) return;
          if (meta.version !== target.versionId) throw Error();
          update(meta);
        })
        .catch(() => {
          if (!request.signal.aborted) fail(unavailable);
        });
    }
    reload();
    document.addEventListener("visibilitychange", reload);
    window.addEventListener("pagehide", reload);
    window.addEventListener("pageshow", reload);
    return () => {
      download.current?.cancel();
      download.current = null;
      active.current?.abort();
      document.removeEventListener("visibilitychange", reload);
      window.removeEventListener("pagehide", reload);
      window.removeEventListener("pageshow", reload);
    };
  }, [client, target.id, target.versionId, actor.workspace, actor.person]);

  async function chooseFolder() {
    if (!info?.progressId || busy || document.hidden) return;
    reset();
    const request = (active.current = new AbortController());
    setBusy("folder");
    try {
      const selected = await pickFolder(false);
      if (request.signal.aborted) return;
      if (savedPart(selected.name) && selected.name !== downloadFolder(info.progressId)) {
        fail("This folder belongs to a different download. Choose its parent folder instead.");
        return;
      }
      selectFolder(selected);
    } catch (error) {
      if (request.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) return;
      if (pickerDenied(error)) {
        deny("folder");
        fail("This browser blocked folder access. You can still try a verified download in this tab.");
      } else fail("Can’t use this folder. Check write permission or choose another location.");
    } finally {
      if (!request.signal.aborted) setBusy(undefined);
    }
  }

  async function saveCopy() {
    if (!savePicker || !info || busy || document.hidden) return;
    reset();
    const job = new CheckedDownload(transfer);
    download.current = job;
    setBusy("download");
    try {
      const handle = await savePicker({ suggestedName: target.name });
      if (download.current !== job) return;
      const result = await job.save(client, actor, target, info, handle, folder);
      if (download.current !== job) return;
      if (document.hidden) {
        update(undefined);
        return;
      }
      update(result.receipt);
      const completed = result.progress;
      const reused = completed?.reused ? " Reused " + displayBytes(completed.reused) + " from this device." : "";
      const skipped = completed?.skipped ? " Files downloaded damaged or unavailable parts again and left existing files untouched." : "";
      const cleanup = completed && info.progressId ? " You can remove the encrypted parts in " + downloadFolder(info.progressId) + "." : "";
      publish({
        kind: "match",
        hash: result.source,
        message: "Saved and verified a copy of v" + result.receipt.number + "." + reused + skipped + cleanup,
      });
    } catch (e) {
      if (download.current !== job || (e instanceof DOMException && e.name === "AbortError")) return;
      if (pickerDenied(e)) {
        selectFolder(undefined);
        deny("file");
        fail("This browser blocked the save picker. Use the standard download, then choose the saved file to check it.");
        return;
      }
      if (e instanceof CopyDenied) {
        selectFolder(undefined);
        update(undefined);
      }
      fail(e instanceof CopyProblem ? e.message : "Couldn’t save a copy in this browser. Use Download and compare the local copy.");
    } finally {
      if (download.current === job) {
        download.current = null;
        transfer(undefined);
        setBusy(undefined);
      }
    }
  }

  async function run(file?: File) {
    if (!info || busy || document.hidden) return;
    reset();
    const request = (active.current = new AbortController());
    const { signal } = request;
    const local = !!file;
    setBusy(local ? "local" : "stored");
    let stage: "access" | "bytes" = "access";
    try {
      const { partBytes, streamDigests } = await import("./storage-digest");
      signal.throwIfAborted();
      const before = await check(signal);
      signal.throwIfAborted();
      const valid = (v: Info) =>
        v.version === target.versionId && v.partBytes === partBytes && v.bytes === info.bytes && v.storage === info.storage;
      if (!valid(before)) throw Error();
      update(before);
      if (file && file.size !== before.bytes) {
        publish({
          kind: "different",
          message:
            "Different file sizes. The selected copy has " +
            file.size.toLocaleString() +
            " bytes and v" +
            info.number +
            " has " +
            info.bytes.toLocaleString() +
            ".",
        });
        return;
      }
      stage = "bytes";
      const stream = file ? file.stream() : await client.driveStream(target.id, target.versionId, actor, signal);
      const digest = await streamDigests(stream, before.bytes, signal, (n) => {
        if (!signal.aborted) progress(n);
      });
      signal.throwIfAborted();
      stage = "access";
      const latest = await check(signal);
      signal.throwIfAborted();
      if (!valid(latest)) throw Error();
      update(latest);
      if (digest.storage === latest.storage) {
        publish({
          kind: "match",
          hash: digest.source,
          message: local ? "Your copy matches v" + latest.number + "." : "Stored bytes match the upload record for v" + latest.number + ".",
        });
      } else if (local) {
        publish({ kind: "different", message: "Your copy differs from v" + latest.number + ". Choose another file or check the version." });
      } else {
        publish({
          kind: "damaged",
          message: "The bytes received differ from the upload record. Keep your original and check again before using this version.",
        });
      }
    } catch {
      if (signal.aborted) return;
      if (stage === "access") {
        update(undefined);
        fail(unavailable);
      } else {
        fail(
          local
            ? "Couldn’t finish reading your copy. Select the file again."
            : "Couldn’t verify the entire version. Check access and your connection, then retry.",
        );
      }
    } finally {
      if (!signal.aborted) setBusy(undefined);
    }
  }
  const hash = outcome?.hash ?? (info && info.bytes <= info.partBytes && outcome?.kind !== "damaged" ? info.storage : undefined);
  const checked = !!outcome?.hash;
  const notice = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!busy && (outcome || error)) notice.current?.focus();
  }, [outcome, error, busy]);
  const percent = copy && info ? (info.bytes ? Math.floor((copy.bytes * 100) / info.bytes) : 100) : 0;
  return (
    <Modal
      open
      title="Verify file"
      onClose={close}
      footer={
        busy === "download" ? (
          <>
            {copy &&
              copy.phase !== "committing" &&
              copy.phase !== "checking" &&
              (copy.phase === "paused" || copy.phase === "interrupted" ? (
                <Button variant="primary" onClick={() => download.current?.resume()}>
                  Resume download
                </Button>
              ) : (
                <Button onClick={() => download.current?.pause()}>Pause download</Button>
              ))}
            <Button disabled={copy?.phase === "committing"} onClick={reset}>
              {copy?.phase === "checking" ? "Stop checking" : "Cancel download"}
            </Button>
          </>
        ) : busy ? (
          <Button onClick={reset}>{busy === "folder" ? "Cancel" : "Cancel check"}</Button>
        ) : (
          <Button onClick={close}>Done</Button>
        )
      }
    >
      <div className="files-verify">
        <div>
          <strong dir="auto">{target.name}</strong>
          {info && (
            <p>
              Version {info.number} · {info.current ? "Current" : "Earlier version"} · {displayBytes(info.bytes)}
            </p>
          )}
          {target.mediaType === "application/x-age" && <p>Checks the encrypted file. Your key stays private.</p>}
        </div>
        {error && (
          <div tabIndex={-1} ref={notice} role="alert">
            {error}
          </div>
        )}
        {info ? (
          <>
            {outcome && (
              <div tabIndex={-1} ref={notice} data-outcome={outcome.kind} role={outcome.kind === "match" ? "status" : "alert"}>
                {outcome.message}
              </div>
            )}
            {(!savePicker || blocked === "file") && !busy && (
              <section>
                <strong>Save a copy</strong>
                <p>Use your browser’s download controls. To check the file afterward, select Choose local copy.</p>
                <a
                  className="files-link"
                  download={target.name}
                  href={client.driveContentUrl(target.id, { version: target.versionId, download: true })}
                >
                  Download v{info.number}
                </a>
              </section>
            )}
            {savePicker && blocked !== "file" && busy !== "download" && (
              <section>
                <strong>Save a verified copy</strong>
                {!folder && (
                  <p>
                    Choose an unused destination. Files checks the upload record and reads the copy back. Keep this tab open to pause or
                    resume.
                  </p>
                )}
                {info.progressId &&
                  !blocked &&
                  supportsFolders() &&
                  (folder ? (
                    <div className="files-progress-choice">
                      <p role="status">
                        Encrypted parts in <strong dir="auto">{downloadFolder(info.progressId)}</strong>
                        {folder.name === downloadFolder(info.progressId) ? (
                          "."
                        ) : (
                          <>
                            {" "}
                            inside <bdi>{folder.name}</bdi>.
                          </>
                        )}{" "}
                        Save the finished copy outside this folder.
                      </p>
                      {!outcome && (
                        <p>
                          To resume later, reopen this version and select the same folder. Files rechecks access and reuses verified parts.
                        </p>
                      )}
                      <Button size="sm" disabled={!!busy} onClick={() => selectFolder(undefined)}>
                        Use this tab only
                      </Button>
                    </div>
                  ) : (
                    <details className="files-progress-choice">
                      <summary>Resume after closing this tab</summary>
                      <p>
                        Choose a device folder to keep or reuse encrypted parts. Allow up to{" "}
                        {displayBytes(2 * info.bytes + 28 * Math.ceil(info.bytes / info.partBytes))} for parts and the final copy.
                      </p>
                      <p>Parts remain after sign-out or cancellation. Delete them on your device when finished.</p>
                      <Button size="sm" disabled={!!busy} onClick={() => void chooseFolder()}>
                        Choose progress folder
                      </Button>
                    </details>
                  ))}
                <Button
                  ref={saveButton}
                  variant={folder ? "primary" : "secondary"}
                  size="sm"
                  disabled={!!busy}
                  onClick={() => void saveCopy()}
                >
                  Download and verify
                </Button>
              </section>
            )}
            {busy === "download" ? (
              <div role="status">
                {copy ? (
                  <>
                    <p>
                      {copyPhase[copy.phase]} · {percent}%
                      {copy.bytes < info.bytes && (
                        <>
                          {" "}
                          · <span className="files-verify-left">{displayBytes(info.bytes - copy.bytes)} left</span>
                        </>
                      )}
                    </p>
                    <progress aria-label="Verified download progress" value={percent} max={100} />
                    {copy.phase === "interrupted" && <p>Check the connection, then resume from the last complete part.</p>}
                    {copy.progress && info.progressId && (
                      <p>
                        {displayBytes(copy.progress.kept)} saved in {downloadFolder(info.progressId)}.
                        {!!copy.progress.reused && " " + displayBytes(copy.progress.reused) + " reused."}
                        {!!copy.progress.skipped &&
                          " An existing part couldn’t be reused. Files downloaded it again and left the local file untouched."}
                      </p>
                    )}
                    {copy.phase === "paused" && <p>Resume here to continue. Closing this window cancels the download.</p>}
                    {folder && copy.phase !== "checking" && (
                      <p>After closing, reopen this version and choose the same progress folder to reuse saved parts.</p>
                    )}
                    {copy.phase === "checking" && <p>The copy has been saved. Stopping this check leaves it on your device.</p>}
                  </>
                ) : (
                  <p>Choose where to save this copy…</p>
                )}
              </div>
            ) : (
              <>
                <section>
                  <strong>Compare a local copy</strong>
                  <p>Select a file from this device. Its name and contents stay here.</p>
                  <input
                    ref={picker}
                    type="file"
                    hidden
                    aria-label="Local copy"
                    onChange={(e) => {
                      const file = e.currentTarget.files?.item(0);
                      e.currentTarget.value = "";
                      if (file) void run(file);
                    }}
                  />
                  <Button size="sm" disabled={!!busy} onClick={() => picker.current?.click()}>
                    Choose local copy
                  </Button>
                </section>
                <section>
                  <strong>Check the stored version</strong>
                  <p>Read {displayBytes(info.bytes)} from storage and compare it with the upload record. No copy is saved.</p>
                  <Button size="sm" disabled={!!busy} onClick={() => void run()}>
                    Verify stored bytes
                  </Button>
                </section>
                {busy && busy !== "folder" && (
                  <div role="status">
                    <p>
                      {busy === "local" ? "Reading local copy" : "Reading stored version"} · {displayBytes(read)} of{" "}
                      {displayBytes(info.bytes)}
                    </p>
                    <progress aria-label="Verification progress" value={read} max={Math.max(1, info.bytes)} />
                  </div>
                )}
              </>
            )}
            {hash && !busy ? (
              <div className="files-checksum">
                <strong>{checked ? "Verified SHA-256" : "Saved SHA-256"}</strong>
                <code dir="ltr">
                  {hash.slice(0, 32)}
                  <wbr />
                  {hash.slice(32)}
                </code>
                <Button
                  size="sm"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(hash);
                      notify("Checksum copied.");
                    } catch {
                      notify("Select and copy the checksum above.");
                    }
                  }}
                >
                  Copy SHA-256
                </Button>
                {clipboard && <span role="status">{clipboard}</span>}
              </div>
            ) : (
              !busy &&
              !hash &&
              !outcome && <p>Files stored a checksum for the upload parts. Run a check to calculate the whole-file SHA-256.</p>
            )}
          </>
        ) : (
          !error && <p role="status">Checking your access…</p>
        )}
      </div>
    </Modal>
  );
}
