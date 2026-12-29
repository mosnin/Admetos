import { lazy, Suspense, useState } from "react";
import type { OfflineFiles, OfflineItem, OfflineState } from "../../lib/offline-files";
import { Button, Modal } from "../../components/ui";
import type { Draft } from "./draft";
import { format, extension } from "./formats";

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
export async function prepareOffline(manager: OfflineFiles, item: OfflineItem["item"], writable: boolean) {
  const { reader } = format(item),
    ext = extension(item.name);
  if (reader === "pdf") {
    await (await import("./pdf")).warmPdf(manager);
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
      await (await import("./workbook/engine")).warmWorkbook(manager);
    }
  } else if (reader === "epub") {
    await import("./epub");
    await (await import("./epub-reader")).warmBook(manager);
  } else if (reader === "iwork") {
    await Promise.all([import("./iwork"), import("./iwork-view")]);
    await (await import("./pdf")).warmPdf(manager);
  } else if (reader === "message") {
    await Promise.all([import("./message"), import("./archive"), import("./archive-view")]);
    await (await import("./message-reader")).warmMessage(manager);
  } else if (reader === "table") await Promise.all([import("./grid"), import("./table"), import("./paged-text")]);
  else if (reader === "zip") await Promise.all([import("./archive"), import("./archive-view")]);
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
