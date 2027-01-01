import type { ReactNode } from "react";
import { Dialog } from "../../../.apollo/build/controls";

export function FilesWindow({title,onClose,children,editor,footer,closeLabel}:{
  title:string; onClose:()=>void; children:ReactNode; editor?:boolean; footer?: ReactNode; closeLabel?:string;
}) {
  return <Dialog open title={title} size="lg" closeLabel={closeLabel ?? "Close"} footer={footer}
    onOpenChange={visible=>{if(!visible)onClose();}}>
    <div className="files-window-frame" data-editor={editor}>{children}</div>
  </Dialog>;
}
