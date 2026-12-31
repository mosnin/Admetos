import { useEffect,useRef,type ReactNode } from "react";
import { X } from "../apollo";
import { IconButton } from "./ui";

export function Sheet({open,onClose,title,children,label,aside,footer}:{
  open:boolean; onClose:()=>void; title:ReactNode; label?:string; children:ReactNode; aside?:ReactNode; footer?:ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    if (open && !dialog.open) dialog.showModal();
    if (!open) dialog.close();
  },[open]);
  return <dialog ref={ref} className="aui-dialog aui-sheet" aria-label={label || (typeof title==="string" ? title : "Details")}
    onCancel={e=>{e.preventDefault();onClose();}}
    onClick={e=>{if(e.target===ref.current) onClose();}}>
    {open && <div className="aui-sheet-inner">
      <header><h2>{title}</h2>{aside}<IconButton icon={X} label="Close" onClick={onClose}/></header>
      <div className="aui-scroll">{children}</div>
      {footer && <footer>{footer}</footer>}
    </div>}
  </dialog>;
}
