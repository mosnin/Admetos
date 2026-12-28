import { useEffect, useState } from "react";
import type { Rendition } from "@admetos/contracts";
import { useClient } from "../../lib/data";
import type { DriveItem } from "../../client/types";
import { MiB } from "./formats";

type State = "checking" | "available" | "working" | "ready" | "disabled" | "failed";
/** A reader can request a conversion only by immutable version. An in-flight
 * lease may already belong to another reader. Keep their work and poll for it. */
export function useRendition(item: DriveItem | undefined, format: Rendition, requested: boolean) {
  const client = useClient(),
    id = item?.id,
    version = item?.versionId;
  const [attempt, retry] = useState(0);
  const [state, set] = useState<State>("checking");
  const [source, ready] = useState<{ bytes?: ArrayBuffer; url: string }>();
  useEffect(() => {
    if (!id || !version) {
      set("disabled");
      return;
    }
    const controller = new AbortController();
    const signal = controller.signal;
    let timer: number;
    const expires = Date.now() + 150000;
    const check = async (start: boolean) => {
      try {
        let result = await client.files({ op: "rendition", id, version, format });
        if (signal.aborted) return;
        if (result.state === "unavailable") {
          set("disabled");
          return;
        }
        if (!requested) {
          set("available");
          return;
        }
        if (result.state === "available" && start) {
          set("working");
          result = await client.files({ op: "rendition", id, version, format, prepare: true });
          if (signal.aborted) return;
        }
        if (result.state === "working" && Date.now() < expires) {
          set("working");
          timer = window.setTimeout(() => void check(false), 1800);
          return;
        }
        if (result.state !== "ready") throw new Error("Unsupported preview");
        const url = client.driveContentUrl(id, { version, rendition: format });
        const bytes = format === "paper" ? await client.driveRead(id, { version, rendition: format, limit: 24 * MiB, signal }) : undefined;
        if (signal.aborted) return;
        ready({ url, bytes });
        set("ready");
      } catch {
        if (!signal.aborted) set(requested ? "failed" : "disabled");
      }
    };
    set("checking");
    ready(undefined);
    void check(true);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [client, id, version, attempt, format, requested]);
  return { state, source, retry: () => retry((n) => n + 1) };
}
