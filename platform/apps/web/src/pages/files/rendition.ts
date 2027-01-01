import { useEffect, useState } from "react";
import type { Rendition } from "@admetos/contracts";
import { useClient } from "../../lib/data";
import { ClientError } from "../../client/port";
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
  const request = JSON.stringify([id, version, attempt, format, requested]);
  const [loaded, identify] = useState("");
  const [state, set] = useState<State>("checking");
  const [failure, explain] = useState<"access" | "capacity">();
  const [source, ready] = useState<{ bytes?: ArrayBuffer; url: string; size: number }>();
  if (loaded !== request) {
    identify(request);
    explain(undefined);
    ready(undefined);
    set(id && version ? "checking" : "disabled");
  }
  useEffect(() => {
    if (!id || !version) return;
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
        ready({ url, bytes, size: result.bytes ?? 0 });
        set("ready");
      } catch (err) {
        if (signal.aborted) return;
        if (err instanceof ClientError) {
          if (["not_found", "forbidden", "blocked", "unauthenticated"].includes(err.code)) explain("access");
          else if (err.status === 429) explain("capacity");
        }
        set(requested ? "failed" : "disabled");
      }
    };
    void check(true);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [client, id, version, request, format, requested]);
  // A caller changing resolution must not see the previous URL under
  // the new format, even for the render before effect cleanup.
  return {
    state: loaded === request ? state : ("checking" as const),
    source: loaded === request ? source : undefined,
    failure: loaded === request ? failure : undefined,
    retry: () => retry((n) => n + 1),
  };
}
