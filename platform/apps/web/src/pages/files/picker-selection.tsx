import type { DriveItem } from "../../client/types";
import { Button } from "../../components/ui";
import { displayBytes } from "./formats";
import type { Choose, PickerPlan } from "./picker";

interface Props {
  items: DriveItem[];
  folder: boolean;
  plan: PickerPlan;
  choose: Choose;
  open: (item: DriveItem) => void;
  blocked: (item: DriveItem) => boolean;
}

/** A picker selection is an input to a separate review. Keep file management
 * actions out of the way while an app is waiting for a response. */
export function PickerSelection({ items, folder, plan, choose, open, blocked }: Props) {
  const only = items.length === 1 ? items[0] : undefined;
  const candidates = items.filter((item) => !blocked(item));
  const { additions, warning } = plan(candidates);
  const count = additions.length;
  const bytes = additions.reduce((n, item) => n + (item.sizeBytes ?? 0), 0);
  const reason =
    candidates.length === 0
      ? "App access is restricted."
      : candidates.length !== items.length
        ? "Some items restrict app access."
        : warning;
  const title = only?.name ?? items.length.toLocaleString() + " selected";
  const label = folder
    ? "Choose folder"
    : count !== items.length
      ? "Review " + count + (count === 1 ? " file" : " files")
      : count === 1
        ? "Choose file"
        : "Choose " + count + " files";
  return (
    <>
      <div className="files-choice-meta">
        <strong dir="auto" title={title}>
          {title}
        </strong>
        {count > 0 && !folder && <span>{displayBytes(bytes)}</span>}
        {reason && <small role="status">{reason}</small>}
      </div>
      <div className="files-choice-buttons">
        {only && (
          <Button size="sm" onClick={() => open(only)}>
            {only.kind === "folder" ? "Open folder" : "Preview"}
          </Button>
        )}
        {!!count && (
          <Button size="sm" variant="primary" onClick={() => choose(candidates[0]!, ...candidates.slice(1))}>
            {label}
          </Button>
        )}
      </div>
    </>
  );
}
