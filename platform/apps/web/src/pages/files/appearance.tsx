import { useState } from "react";
import type { FilesAppearance, FilesColumn, FilesSettings } from "@admetos/contracts";
import { Button, Modal } from "../../components/ui";
import "./appearance.css";

export const defaultAppearance: FilesAppearance = {
  mixed: false,
  iconsOnly: false,
  columns: ["context", "date", "size"],
};
export const labels: Record<FilesColumn, string> = {
  context: "Added by or location",
  date: "Modified",
  size: "File size",
  type: "File type",
  opened: "Last opened",
  rights: "Your access",
  space: "Library",
};
type Choice = FilesColumn | "";
const positions = (values: FilesColumn[]): Choice[] => [values[0] ?? "", values[1] ?? "", values[2] ?? ""];
/** Choosing a column twice swaps positions. An empty position stays put
 * while editing so the control under the pointer never moves. */
export function position(columns: Choice[], i: number, value: Choice) {
  const next = [...columns];
  const occupied = value ? next.indexOf(value) : -1;
  if (occupied >= 0) next[occupied] = next[i] ?? "";
  next[i] = value;
  return next;
}
type Props = { settings: FilesSettings; save: (patch: Partial<FilesSettings>) => void; close: () => void; workspace: string };
export function AppearanceDialog({ settings, save, close, workspace }: Props) {
  const current = settings.appearance ?? defaultAppearance;
  const [density, space] = useState(settings.density);
  const [columns, setColumns] = useState(() => positions(current.columns));
  const [iconsOnly, icons] = useState(current.iconsOnly);
  const [mixed, mix] = useState(current.mixed);
  const apply = () => {
    save({ density, appearance: { iconsOnly, mixed, columns: columns.filter((key): key is FilesColumn => !!key) } });
    close();
  };
  const reset = () => {
    space("comfortable");
    setColumns(positions(defaultAppearance.columns));
    icons(false);
    mix(false);
  };
  return (
    <Modal
      open
      title="View options"
      onClose={close}
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button variant="primary" onClick={apply}>
            Apply
          </Button>
        </>
      }
    >
      <div className="files-appearance">
        <div className="files-options-scope">
          <span>
            Only you in <bdi>{workspace}</bdi>
          </span>
          <button className="files-link" onClick={reset}>
            Reset to defaults
          </button>
        </div>
        <fieldset>
          <legend>Spacing</legend>
          <div className="files-spacing">
            {(["compact", "comfortable", "spacious"] as const).map((key) => (
              <label key={key} data-spacing={key}>
                <input type="radio" name="spacing" value={key} checked={density === key} onChange={() => space(key)} />
                <span aria-hidden>
                  <i />
                  <i />
                  <i />
                </span>
                {key[0]!.toUpperCase() + key.slice(1)}
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend>List columns</legend>
          <div className="files-column-choices">
            {columns.map((value, index) => (
              <label key={index}>
                <span>{["First", "Second", "Third"][index]}</span>
                <select
                  aria-label={["First", "Second", "Third"][index] + " column after Name"}
                  value={value}
                  onChange={(e) => setColumns(position(columns, index, e.target.value as Choice))}
                >
                  <option value="">None</option>
                  {Object.entries(labels).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <p>Name stays first. On narrow screens, the leftmost columns take priority.</p>
        </fieldset>
        <div className="files-view-switches">
          <label>
            <input type="checkbox" checked={!mixed} onChange={(e) => mix(!e.target.checked)} />
            <span>
              Show folders first<small>Turn off to sort folders and files together.</small>
            </span>
          </label>
          <label>
            <input type="checkbox" checked={!iconsOnly} onChange={(e) => icons(!e.target.checked)} />
            <span>
              Show content previews<small>Thumbnails, text samples and search excerpts while browsing.</small>
            </span>
          </label>
        </div>
      </div>
    </Modal>
  );
}
