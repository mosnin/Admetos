import { useEffect, useRef, type ReactNode } from "react";
import { useVeiled } from "../../components/preloader/veil";

/** The preview and editor are siblings of the existing app sheets. A native
 * modal keeps keyboard focus and returns it to the opener when closed. */
export function FilesWindow({ title, onClose, children, editor }: { title: string; onClose: () => void; children: ReactNode; editor?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const veiled = useVeiled();
  useEffect(() => {
    const dialog = ref.current!;
    if (!veiled && !dialog.open) dialog.showModal();
    return () => dialog.close();
  }, [veiled]);
  return (
    <dialog
      ref={ref}
      className="files-window"
      data-editor={editor}
      aria-label={title}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      onCancel={(e) => {
        if (e.target === ref.current) {
          e.preventDefault();
          onClose();
        }
      }}
    >
      <div className="files-window-frame">{children}</div>
    </dialog>
  );
}
