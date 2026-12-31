import { RowAction } from "../../components/actions";
import type { DriveItem } from "../../client/types";
import { useOrganizer } from "./organizer";
import { SymbolIcon } from "./symbol";

export function Place({ d, inRow, full }: { d: DriveItem; inRow?: boolean; full?: boolean }) {
  const { rootName, locate } = useOrganizer();
  const text = d.restrictedParent ? "Shared item" : (d.parentName ?? rootName(d));
  const label = d.parentName && !d.restrictedParent ? rootName(d) + " / " + d.parentName : text;
  return (
    <RowAction
      type="button"
      title={label}
      tabIndex={inRow ? -1 : undefined}
      aria-label={"Show location of " + d.name + " in " + label}
      className="files-place"
      disabled={!!d.restrictedParent}
      onClick={() => locate(d)}
    >
      <SymbolIcon
        name={d.restrictedParent ? "lock" : d.parentName ? "folder" : d.space === "private" ? "lock" : d.sharedSpace ? "people" : "folder"}
        size={14}
      />
      <span dir="auto">{full ? label : text}</span>
    </RowAction>
  );
}
