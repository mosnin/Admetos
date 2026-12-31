import { InlineAction } from "../../components/actions";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { DriveItem, DriveUsageView } from "../../client/types";
import { useResource } from "../../lib/data";
import { Button, Input, Modal } from "../../components/ui";
import { displayBytes } from "./formats";
import { family, fileSupport, type FamilyKey } from "./support";
import "./guide.css";

type Counts = Partial<Record<FamilyKey, number>>;
type Tracker = { counts: Counts; add: (type: FamilyKey) => void; reset: () => void };
const Session = createContext<Tracker | null>(null);

/** Only counts in the current Files panel. Nothing leaves this tab and no
 * file identifiers, names, timestamps or account information are retained. */
export function PreviewSession({ children }: { children: ReactNode }) {
  const [counts, set] = useState<Counts>({});
  const add = useCallback((type: FamilyKey) => set((c) => ({ ...c, [type]: (c[type] ?? 0) + 1 })), []);
  return <Session.Provider value={{ counts, add, reset: () => set({}) }}>{children}</Session.Provider>;
}
export function useUnsupported(item: DriveItem | undefined, failed: boolean) {
  const add = useContext(Session)?.add;
  const once = useRef(false);
  useEffect(() => {
    if (add && failed && item && !once.current) {
      once.current = true;
      add(family(item));
    }
  }, [add, failed, item]);
}
export function FormatsButton({ usage, focus }: { usage?: DriveUsageView; focus?: FamilyKey }) {
  const [open, show] = useState(false);
  return (
    <>
      <InlineAction type="button" className="files-link" onClick={() => show(true)}>
        Supported formats
      </InlineAction>
      {open &&
        (usage ? <Guide focus={focus} usage={usage} close={() => show(false)} /> : <DetectedGuide focus={focus} close={() => show(false)} />)}
    </>
  );
}

function DetectedGuide({ focus, close }: { focus?: FamilyKey; close: () => void }) {
  const { data } = useResource("files:format-capabilities", (c) => c.driveUsage());
  return <Guide focus={focus} usage={data} close={close} />;
}
export function Guide({ usage, focus, close }: { usage?: DriveUsageView; focus?: FamilyKey; close: () => void }) {
  const tracker = useContext(Session);
  const [q, query] = useState("");
  const rows = fileSupport(usage),
    key = q.toLowerCase().trim().replace(/^\./, "");
  const keys = Object.keys(rows) as FamilyKey[];
  const shown = keys.filter((k) => !key || [rows[k].name, rows[k].types].join(" ").toLowerCase().includes(key));
  const counted = keys.filter((k) => tracker?.counts[k]);
  return (
    <Modal open wide onClose={close} title="Supported formats" footer={<Button onClick={close}>Done</Button>}>
      <div className="files-guide">
        <p>
          Store any file that passes security checks{usage?.maxFileBytes ? " up to " + displayBytes(usage.maxFileBytes) + " per file" : ""}. You
          can download the original. Preview limits apply only inside Files.
        </p>
        <p>Use New → Encrypted file to encrypt a copy, verify your own key or open an age file. Keep a separate backup of your private key.</p>
        <p>For protected DOCX, XLSX or PPTX, choose New → Open protected Office file. Use your password to preview on this device.</p>
        <Input
          type="search"
          autoFocus
          placeholder="Find a format or extension"
          aria-label="Find a format or extension"
          value={q}
          onChange={(e) => query(e.target.value)}
        />
        <div className="files-type-list">
          {shown
            .sort((a, b) => Number(b === focus) - Number(a === focus))
            .map((k) => {
              const row = rows[k];
              return (
                <details key={k} open={k === focus || shown.length === 1 ? true : undefined}>
                  <summary>
                    <strong>{row.name}</strong>
                    <span>{row.types}</span>
                  </summary>
                  <dl>
                    <dt>Preview</dt>
                    <dd>{row.preview}</dd>
                    <dt>Search</dt>
                    <dd>{row.search}</dd>
                    <dt>Edit</dt>
                    <dd>{row.edit}</dd>
                    <dt>Export</dt>
                    <dd>{row.output}</dd>
                  </dl>
                </details>
              );
            })}
          {!shown.length && <p>Other formats can be stored and downloaded. Use a compatible app to open them.</p>}
        </div>
        <p>
          All files can be found by name. Indexing takes time and may cover only part of a file. Permissions, encryption and file contents affect
          which actions are available.
        </p>
        {tracker && counted.length > 0 && (
          <details className="files-issues">
            <summary>Unavailable previews in this session</summary>
            <p>These counts stay in this Files panel. They disappear when you leave.</p>
            <ul>
              {counted.map((k) => (
                <li key={k}>
                  {rows[k].name} · {tracker.counts[k]}
                </li>
              ))}
            </ul>
            <InlineAction type="button" className="files-link" onClick={tracker.reset}>
              Clear counts
            </InlineAction>
          </details>
        )}
      </div>
    </Modal>
  );
}
