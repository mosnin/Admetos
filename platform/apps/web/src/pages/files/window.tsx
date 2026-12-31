import type { ReactNode } from "react";
import { Dialog } from "../../../.apollo/build/controls";

/** The reader owns its toolbar. Apollo manages the modal stack, escape and focus return. */
export function FilesWindow({ title, onClose, children, editor }: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  editor?: boolean;
}) {
  return (
    <Dialog
      open
      title={title}
      aria-label={title}
      closeButton={false}
      className="files-window"
      data-editor={editor}
      onOpenChange={(visible) => { if (!visible) onClose(); }}
    >
      <div className="files-window-frame">{children}</div>
    </Dialog>
  );
}
