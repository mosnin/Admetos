import { lazy, Suspense, useState } from "react";
import type { OfflineFiles, OfflineItem, OfflineState } from "../../lib/offline-files";
import { Button, Modal } from "../../components/ui";
import type { Draft } from "./draft";
import { format, extension, offlineDownloadOnly } from "./formats";

const fields = () => import("./structured-editor");
const writer = () => import("./writer/editor");
const workbook = () => import("./workbook/editor");
const slides = () => import("./slides/editor");
const Fields = lazy(fields);
const Document = lazy(writer);
const Book = lazy(workbook);
const Deck = lazy(slides);

// Load code, styles and isolated workers during the permission-checked
// pin operation. A fresh tab must never need to have edited a file first.
export async function prepareOffline(manager: OfflineFiles, item: OfflineItem["item"], writable: boolean, signal: AbortSignal) {
  if (offlineDownloadOnly(item)) return;
  const { reader } = format(item),
    ext = extension(item.name);
  const warm = async (load: Promise<(manager: OfflineFiles) => Promise<void>>) => {
    const start = await load;
    signal.throwIfAborted();
    await start(manager);
  };
  if (reader === "audio" || reader === "video") await import("./player");
  else if (reader === "pdf") {
    await warm(import("./pdf").then((m) => m.warmPdf));
    if (writable) await fields();
  } else if (reader === "office") {
    await Promise.all([import("./office"), import("./grid"), import("./native-package")]);
    if (ext === "pptx") await Promise.all([import("./slides/stage"), import("./slides/model")]);
    if (ext === "docx") await Promise.all([import("./writer/reader"), import("./writer/model")]);
    if (ext === "xlsx") await import("./workbook/model");
    if (!writable || !["docx", "xlsx", "pptx"].includes(ext)) return;
    await Promise.all([fields(), import("./office-edit")]);
    if (ext === "docx") await writer();
    if (ext === "pptx") await Promise.all([slides(), import("./slides/export")]);
    if (ext === "xlsx") {
      await workbook();
      await warm(import("./workbook/engine").then((m) => m.warmWorkbook));
    }
  } else if (reader === "epub") {
    await import("./epub");
    await warm(import("./epub-reader").then((m) => m.warmBook));
  } else if (reader === "iwork") {
    await Promise.all([import("./iwork"), import("./iwork-view")]);
    await warm(import("./pdf").then((m) => m.warmPdf));
  } else if (reader === "table") await Promise.all([import("./grid"), import("./table"), import("./paged-text")]);
  else if (reader === "text") await Promise.all([import("./text"), import("./paged-text")]);
  else if (reader === "code" || reader === "markdown") {
    const [text] = await Promise.all([import("./text-reader"), import("./text"), import("./paged-text")]);
    signal.throwIfAborted();
    await Promise.all([text.warmText(manager), ...(["html", "htm", "svg"].includes(ext) ? [text.warmHtml(manager)] : [])]);
  } else if (reader === "zip" || reader === "message") {
    // No contents have been read yet. An attachment can itself be an
    // archive, so prepare all bounded member viewers, including workers.
    // Wait for the imports together and recheck the session before creating
    // any long-lived workers. A sign-out during import must not leave one.
    const [text, archive, mail, book, pdf] = await Promise.all([
      import("./text-reader"),
      import("./browse-archive"),
      import("./message-reader"),
      import("./epub-reader"),
      import("./pdf"),
      import("./archive"),
      import("./archive-view"),
      import("./text"),
      import("./message"),
      import("./epub"),
      import("./iwork"),
      import("./iwork-view"),
      import("./table"),
      import("./grid"),
      import("./office"),
      import("./native-package"),
      import("./slides/stage"),
      import("./slides/model"),
      import("./writer/reader"),
      import("./writer/model"),
      import("./workbook/model"),
    ]);
    signal.throwIfAborted();
    await Promise.all([
      text.warmText(manager),
      text.warmHtml(manager),
      archive.warmArchives(manager),
      mail.warmMessage(manager),
      book.warmBook(manager),
      pdf.warmPdf(manager),
    ]);
  }
}

export type OfflineEditing = {
  manager: OfflineFiles;
  revision: number;
  queue: (bytes: ArrayBuffer | Uint8Array<ArrayBuffer>) => Promise<void>;
};
type Props = {
  manager: OfflineFiles;
  state: OfflineState;
  row: OfflineItem;
  revision: number;
  cancel: () => void;
  queued: () => void;
};

export function OfflineEditor({ manager, state, row, revision, cancel, queued }: Props) {
  const [draft, resume] = useState<Draft>();
  const [discard, ask] = useState(false);
  const { item } = row;
  const locked = state.locked || !row.writable || row.revision !== revision;
  const offline: OfflineEditing = {
    manager,
    revision,
    async queue(input) {
      if (locked) throw new Error("Access changed. Check this file again.");
      const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
      const data = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer;
      try {
        await manager.draft(item.id, data, revision);
        queued();
      } finally {
        bytes.fill(0);
        if (data !== bytes.buffer) new Uint8Array(data).fill(0);
      }
    },
  };
  const Editor = draft?.book ? Book : draft?.deck ? Deck : Document;
  // Keep unqueued work mounted through a successful permission refresh.
  // Revoked or expired entries are removed by OfflineHost.
  return (
    <>
      <div className="files-offline-edit" hidden={locked} inert={locked}>
        <Suspense fallback={<p role="status">Opening offline editor…</p>}>
          {draft ? (
            <Editor draft={draft} offline={offline} target={{ folder: null }} onClose={cancel} onSaved={queued} />
          ) : (
            <Fields item={item} close={cancel} resume={resume} offline={offline} />
          )}
        </Suspense>
      </div>
      {locked && (
        <Modal
          open
          title={discard ? "Discard unqueued changes?" : "Offline editor paused"}
          onClose={() => ask(false)}
          footer={
            <>
              {discard ? (
                <>
                  <Button onClick={() => ask(false)}>Keep changes</Button>
                  <Button variant="danger" onClick={cancel}>
                    Discard changes
                  </Button>
                </>
              ) : (
                <>
                  <Button onClick={() => ask(true)}>Discard unqueued changes</Button>
                  <Button variant="primary" disabled={!state.online} onClick={() => void manager.verify()}>
                    Check again
                  </Button>
                </>
              )}
            </>
          }
        >
          {discard
            ? "Only the changes in this window will be lost."
            : state.locked
              ? "Checking access. If the connection was interrupted, reconnect and try again."
              : !row.writable
                ? "Editing access changed. The saved offline copy is still available."
                : "Your queued version changed. Reopen it before editing."}
        </Modal>
      )}
    </>
  );
}
