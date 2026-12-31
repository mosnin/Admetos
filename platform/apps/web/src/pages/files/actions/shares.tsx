import { useResource } from "../../../lib/data";
import { useMemo } from "react";
import type { DriveShareView } from "../../../client/types";
import { Grant } from "../access";
import { shareLabel } from "./people";

/** The workspace's people and agents by id, as the share sheet's pickers list them, to name who a share is with. */
function useShareNames(): ReadonlyMap<string, string> {
  const members = useResource("members", (c) => c.members());
  const agents = useResource("agents", (c) => c.agents());
  const people = members.status === "ready" ? members.data.members : null;
  const bots = members.data?.agents ?? (agents.status === "ready" ? agents.data : null);
  return useMemo(
    () =>
      new Map([
        ...(members.data?.teams ?? []).map((t) => [t.id, t.name] as const),
        ...(people ?? []).map((m) => [m.id, m.name] as const),
        ...(bots ?? []).map((a) => [a.id, a.name] as const),
      ]),
    [people, bots, members.data?.teams],
  );
}

export function Shares({
  id,
  shares,
  onRemove,
  reload,
}: {
  id: string;
  shares: DriveShareView[];
  onRemove?: (s: DriveShareView) => void;
  reload?: () => void;
}) {
  const names = useShareNames();
  const revision = shares.map((s) => s.id + s.role + s.expiresAt).join("/");
  return (
    <ul className="divide-y divide-border">
      {shares.map((s) => (
        <Grant
          id={id}
          key={s.id + s.role + s.expiresAt}
          revision={revision}
          name={shareLabel(s, names)}
          grant={s}
          onRemove={onRemove}
          reload={reload}
        />
      ))}
    </ul>
  );
}
