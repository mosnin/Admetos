import {useState} from "react";
import type { FilesAppearance, FilesColumn, FilesSettings } from "@admetos/contracts";
import {Dialog, Select, WorkspaceButton, Switch} from "../../../.apollo/build/controls";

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
  const [columns,setColumns]=useState(()=>positions(current.columns));
  const [mixed,mix]=useState(current.mixed);
  const apply=()=>{
    save({appearance:{...current,mixed,columns:columns.filter((key):key is FilesColumn=>!!key)}});
    close();
  };
  return <Dialog open size="sm" title="View options" description={`Choose the columns shown after Name in ${workspace}.`}
    onOpenChange={open=>{if(!open)close();}}
    footer={<>
      <WorkspaceButton variant="ghost" onClick={()=>{mix(false);setColumns(positions(defaultAppearance.columns));}}>Reset</WorkspaceButton>
      <WorkspaceButton variant="secondary" onClick={close}>Cancel</WorkspaceButton>
      <WorkspaceButton onClick={apply}>Apply</WorkspaceButton>
    </>}>
    {columns.map((value,i)=><Select key={i} value={value} label={["First column","Second column","Third column"][i]}
      options={[{value:"",label:"None"},...Object.entries(labels).map(([value,label])=>({value,label}))]}
      onChange={next=>setColumns(position(columns,i,next as Choice))}/>)}
    <Switch label="Show folders first" checked={!mixed} onChange={event=>mix(!event.target.checked)}/>
  </Dialog>;
}
