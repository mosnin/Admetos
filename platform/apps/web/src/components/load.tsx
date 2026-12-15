// One way to draw a resource's three states inside the card: loading keeps the row geometry, an error
// says what happened and offers a retry, and stale data stays on screen with a line saying why it is stale.
import type { ReactNode } from "react";
import type { Resource } from "../lib/data";
import { ErrorState } from "./ui";
import { GroupSkeleton } from "./group-list";

export function Load<T>({ r, rows, children }: { r: Resource<T>; rows?: number; children: (data: T) => ReactNode }) {
  if (r.status === "loading") return <GroupSkeleton rows={rows} />;
  if (r.status === "error") return <ErrorState error={r.error} onRetry={r.reload} />;
  return (
    <>
      {r.error ? (
        <p role="status" className="border-b border-border px-6 py-2 text-[0.75rem] text-faint">
          {r.error.code === "offline" ? "Offline. Showing what you last saw." : "Could not refresh. Showing what you last saw."}
        </p>
      ) : null}
      {children(r.data)}
    </>
  );
}
