import { useState, useEffect, useRef, useEffectEvent } from "react";
import type { FilesReplies } from "@admetos/contracts";
import { Button } from "../../components/ui";
import { useClient } from "../../lib/data";
import { useFilesIdentity } from "./identity";
import { linkPath } from "./attachments";
import { CompareVisit } from "./compare-visit";
import "./sources.css";

type Changes = FilesReplies["catchUp"];

export function CatchUp({ tick }: { tick: number }) {
  const [page, set] = useState<Changes>(),
    [busy, wait] = useState(false),
    [failed, fail] = useState(false);
  const { workspace, actor } = useFilesIdentity(),
    client = useClient();
  const seq = useRef(0);
  async function read(older?: Changes) {
    const n = ++seq.current;
    wait(true);
    fail(false);
    try {
      let offset = older?.next;
      let r: Changes,
        remaining = 5;
      do {
        r = await client.files({ op: "catchUp", offset });
        if (seq.current !== n) return;
        offset = r.next;
      } while (!r.items.length && offset !== undefined && --remaining > 0);
      set({ items: [...(older?.items ?? []), ...r.items.filter((item) => !older?.items.some((i) => i.id === item.id))], next: r.next });
    } catch {
      if (seq.current === n && older) fail(true);
    } finally {
      if (seq.current === n) wait(false);
    }
  }
  const [changesScope, setChangesScope] = useState({ actor, client, tick });
  if (changesScope.actor !== actor || changesScope.client !== client || changesScope.tick !== tick) {
    setChangesScope({ actor, client, tick });
    set(undefined);
  }
  const reloadPage = useEffectEvent(() => read());
  useEffect(() => {
    const invalidate = () => { seq.current++; };
    let live = true;
    void Promise.resolve().then(() => { if (live && !document.hidden) void reloadPage(); });
    const focus = () => {
      set(undefined);
      if (!document.hidden) void reloadPage();
      else seq.current++;
    };
    document.addEventListener("visibilitychange", focus);
    return () => {
      live = false;
      document.removeEventListener("visibilitychange", focus);
      invalidate();
    };
  }, [actor, client, tick]);
  if (!page || (!page.items.length && page.next === undefined)) return null;
  return (
    <details className="files-catch-up">
      <summary>
        Changed since you last opened{" "}
        {page.items.length > 0 && (
          <span>
            {page.items.length}
            {page.next !== undefined ? "+" : ""}
          </span>
        )}
      </summary>
      <div>
        {page.items.map((i) => {
          const count = i.number - i.seenNumber;
          return (
            <article key={i.id}>
              <div>
                <a href={linkPath({ id: i.id, version: i.version, workspace })}>{i.name}</a>
                <p>
                  {count} new {count === 1 ? "version" : "versions"} since {new Date(i.opened).toLocaleDateString()} · v{i.seenNumber} → v
                  {i.number}
                </p>
                {i.note && <blockquote>{i.note}</blockquote>}
              </div>
              {i.seenVersion && (
                <div className="files-change-actions">
                  <a href={linkPath({ id: i.id, version: i.seenVersion, workspace })}>Previous v{i.seenNumber}</a>
                  <CompareVisit change={i} key={i.seenVersion + i.version} />
                </div>
              )}
            </article>
          );
        })}
        {failed && <p role="alert">Couldn’t check for more changes.</p>}
        {page.next !== undefined && (
          <Button size="sm" loading={busy} onClick={() => void read(page)}>
            Check more files
          </Button>
        )}
      </div>
    </details>
  );
}
