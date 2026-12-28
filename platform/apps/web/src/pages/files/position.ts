import { useCallback, useEffect, useRef, useState } from "react";
import type { ReaderPosition } from "@admetos/contracts";
import { useClient } from "../../lib/data";
import type { DriveItem } from "../../client/types";

/** One person's place in one revision. Avoid shared links, invitations and
 * public folder reads. A failed sync must not prevent reading the file. */
export function usePosition(item: DriveItem | undefined, kind: ReaderPosition["kind"]) {
  const client = useClient(),
    id = item?.id,
    version = item?.versionId;
  const [saved, change] = useState<number>();
  const moved = useRef(false);
  const previous = useRef(Promise.resolve());
  useEffect(() => {
    let current = true;
    if (id && version)
      void client.files({ op: "position", id, version }).then(
        (p) => {
          if (current && !moved.current && p?.kind === kind) change(p.value);
        },
        () => undefined,
      );
    return () => {
      current = false;
    };
  }, [id, version, kind, client]);
  const write = useCallback(
    (value: number | null) => {
      moved.current = true;
      if (!id || !version) return;
      const position = value === null ? null : { kind, value: Math.round(value) };
      previous.current = previous.current
        .then(() => client.files({ op: "position", id, version, position }))
        .then(
          () => undefined,
          () => undefined,
        );
    },
    [client, id, version, kind],
  );
  return { saved, write };
}
