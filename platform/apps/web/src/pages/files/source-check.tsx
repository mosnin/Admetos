import { useEffect, useState } from "react";
import { Button } from "../../components/ui";
import { useClient } from "../../lib/data";

/** Verification returns reference ids only for out-of-scope targets. */
export function CollectionCheck({
  collection,
  tick,
  refresh,
  compact,
}: {
  collection?: string;
  tick: number;
  refresh?: () => void;
  compact?: boolean;
}) {
  const client = useClient();
  const [state, set] = useState<{ key: string; hidden: string[]; more: boolean }>();
  const [error, fail] = useState(false);
  const [removing, wait] = useState(false);
  const [revision, bump] = useState(0);
  const key = JSON.stringify([collection, tick, revision]);
  const [checkKey, setCheckKey] = useState(key);
  if (checkKey !== key) {
    setCheckKey(key);
    fail(false);
  }
  useEffect(() => {
    if (!collection) return;
    let active = true;
    async function verify(id: string) {
      let offset: number | undefined,
        hidden: string[] = [];
      do {
        const reply = await client.files({ op: "sourceCheck", collection: id, offset });
        if (!active) return;
        hidden = hidden.concat(reply.unavailable);
        offset = reply.next;
      } while (offset !== undefined && offset < 2000);
      set({ key, hidden, more: offset !== undefined });
    }
    void verify(collection).catch(() => active && fail(true));
    return () => {
      active = false;
    };
  }, [client, key, collection]);
  const list = state?.key === key ? state.hidden : [];
  const remove = async () => {
    wait(true);
    try {
      for (const id of list) await client.files({ op: "unlink", id });
      refresh?.();
      bump((n) => n + 1);
    } catch {
      fail(true);
    } finally {
      wait(false);
    }
  };
  if (compact && !list.length && !error) return null;
  return (
    <div className={compact ? "embed-unavailable" : "files-notice"}>
      {!compact && "Personal collection · Removing a reference keeps the original and its access settings. "}
      {list.length > 0 && (
        <span>
          {list.length} unavailable {list.length === 1 ? "source" : "sources"} hidden.{" "}
          {!compact && (
            <Button size="sm" loading={removing} onClick={() => void remove()}>
              Remove unavailable references
            </Button>
          )}
        </span>
      )}
      {state?.key === key && state.more && <span> Checked the first 2,000 references.</span>}
      {error && (
        <span role="alert">
          {" "}
          Couldn’t verify all references.{" "}
          <Button size="sm" onClick={() => bump((n) => n + 1)}>
            Retry
          </Button>
        </span>
      )}
    </div>
  );
}
