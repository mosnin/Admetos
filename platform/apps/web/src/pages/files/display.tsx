import { RowAction } from "../../components/actions";
import { useState } from "react";
import { useViewChoices } from "../../components/file-preferences";
import type { FilesDisplay, FolderColor } from "@admetos/contracts";
import { Folder } from "../../components/icons";
import { Modal } from "../../components/ui";
import { useClient, useResource } from "../../lib/data";
import type { DriveItem } from "../../client/types";

const defaults: FilesDisplay = { layout: "list", sort: "name", ascending: true };

/** Apply immediately and serialize saves. The last click must win, even on
 * a slow connection. Switching accounts remounts the entire Files scope. */
export function useDisplay(onError: (message: string) => void) {
  const client = useClient();
  const { layout } = useViewChoices();
  const saved = useResource("files:display", (c) => layout.load(() => c.driveDisplay()));
  const [local, setLocal] = useState<FilesDisplay>();
  const current = local ?? saved.data ?? layout.current ?? defaults;
  const change = (update: Partial<FilesDisplay>) => {
    const next = { ...current, ...update };
    setLocal(next);
    void layout.save(() => client.driveDisplay(next)).then(saved.set, () => {
      onError("Your layout changed here, but couldn’t be saved to your account.");
    });
  };
  // Mount the writable folder with its actual sort. Switching from the
  // default listing to a late preference can tear down the file picker
  // between a user's selection and the browser's asynchronous change event.
  return { current, change, ready: saved.status !== "loading" };
}
export type DisplaySettings = ReturnType<typeof useDisplay>;

const colors: Record<FolderColor, string> = {
  blue: "#4285da",
  teal: "#199687",
  green: "#5a9e3f",
  amber: "#d9941f",
  coral: "#dc644c",
  pink: "#d95496",
  violet: "#905cdb",
  slate: "#637386",
};
export const folderColor = (d: DriveItem) => (d.kind === "folder" && d.color ? colors[d.color] : undefined);
const options = [null, ...(Object.keys(colors) as FolderColor[])];
export function ColorDialog({ item, close, choose }: { item: DriveItem; close: () => void; choose: (color: FolderColor | null) => void }) {
  return (
    <Modal open title="Folder color" onClose={close}>
      <p className="text-[13px] leading-5 break-words">
        Choose a color for <strong>{item.name}</strong>. Only you see this change.
      </p>
      <div role="group" aria-label="Folder color" className="files-color-palette">
        {options.map((color) => (
          <RowAction key={color ?? "default"} type="button" aria-pressed={(item.color ?? null) === color} onClick={() => choose(color)}>
            <span style={{ color: color ? colors[color] : "#777eb5" }}>
              <Folder size={27} />
            </span>
            {color ? color[0]!.toUpperCase() + color.slice(1) : "Default"}
          </RowAction>
        ))}
      </div>
    </Modal>
  );
}
