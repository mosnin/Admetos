import { useEffect, useRef } from "react";
import { useNavigate } from "react-router";
import { CommandMenu, type CommandGroup } from "../apollo";

export function SearchDialog({ groups, run, close }: {
  groups: CommandGroup[];
  run:(id:string)=>void;
  close:()=>void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const navigate = useNavigate();
  useEffect(() => {
    const d = dialog.current!;
    d.showModal();
    d.querySelector("input")?.focus();
    return () => d.close();
  }, []);
  return <dialog className="workspace-search" ref={dialog} aria-label="Find in workspace"
    onClick={e => { if (e.target === dialog.current) close(); }}
    onCancel={e => { e.preventDefault(); close(); }}>
    <CommandMenu groups={groups} placeholder="Find a page or search activity" autoFocus onClose={close}
      onRun={(id,query) => {
        close();
        if (id === "ask") navigate("/work?q=" + encodeURIComponent(query ?? ""));
        else run(id);
      }}/>
  </dialog>;
}
