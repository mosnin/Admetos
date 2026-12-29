import { lazy, Suspense, useEffect, useState } from "react";
import type { CatchUpItem } from "@admetos/contracts";
import type { DriveFileDetail } from "../../client/types";
import { useClient } from "../../lib/data";
import { Button } from "../../components/ui";
const CompareVersions = lazy(() => import("./file-changes").then((c) => ({ default: c.CompareVersions })));
import { compareLimit } from "./comparison";
import { format } from "./formats";

/** Comparing the last open with the current version is an explicit read.
 * It never advances the last-open marker. Avoid a metadata fetch per row. */
export function CompareVisit({ change }: { change: CatchUpItem }) {
  const client = useClient();
  const [state, set] = useState<DriveFileDetail | "waiting" | "changed" | "large" | "unavailable">();
  const waiting = state === "waiting";
  useEffect(() => {
    if (!waiting) return;
    let active = true;
    void client.driveFile(change.id).then(
      (file) => {
        if (!active) return;
        const previous = file.versions.find((v) => v.id === change.seenVersion);
        const current = file.versions.find((v) => v.current);
        const limit = compareLimit(file.item);
        if (file.external || file.delivery?.denied.includes("download") || !limit) {
          set("unavailable");
          return;
        }
        if (!previous || previous.current || current?.id !== change.version || current.version !== change.number) {
          set("changed");
          return;
        }
        set(previous.bytes > limit || current.bytes > limit ? "large" : file);
      },
      () => {
        if (active) set("unavailable");
      },
    );
    return () => {
      active = false;
    };
  }, [waiting, client, change.id, change.seenVersion, change.version, change.number]);
  const reader = format({ name: change.name, kind: "other" }).reader;
  if (!change.seenVersion || !["text", "code", "markdown", "table", "office"].includes(reader)) return null;
  const file = state && typeof state !== "string" ? state : undefined;
  const previous = file?.versions.find((v) => v.id === change.seenVersion);
  return (
    <>
      <Button size="sm" loading={waiting} onClick={() => set("waiting")}>
        Compare changes
      </Button>
      {file && previous && (
        <Suspense fallback={<p role="status">Opening comparison…</p>}>
          <CompareVersions file={file} active={previous} close={() => set(undefined)} />
        </Suspense>
      )}
      {state === "changed" && <p role="status">The versions changed. Refresh Files to check again.</p>}
      {state === "large" && <p role="status">These versions are too large to compare. Open each version to review the changes.</p>}
      {state === "unavailable" && <p role="alert">Can’t compare these versions. Check your access or open the file.</p>}
    </>
  );
}
