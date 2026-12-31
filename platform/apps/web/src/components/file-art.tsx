import type { CSSProperties } from "react";
import { BenchoFolder, TransferFile, palette } from "../../.apollo/build/controls";
import "./file-art.css";

const colors: Record<string, string> = {};
for (const [tint, extensions] of [
  [palette.red600, "PDF"],
  [palette.indigo600, "DOC DOCX DOCM RTF ODT MD TXT PAGES"],
  [palette.rose600, "JPG JPEG PNG GIF WEBP HEIC SVG MP4 MOV AVI WAV MP3 WEBM"],
  [palette.emerald700, "XLS XLSX XLSM CSV ODS TSV NUMBERS"],
  [palette.amber700, "PPT PPTX ODP KEY ZIP RAR 7Z TAR GZ"],
  [palette.gray700, "C CPP CS TS PY JS RS TSX JSX SQL JSON YAML HTML CSS XML"],
] as const) {
  for (const extension of extensions.split(" ")) colors[extension] = tint;
}

export function FileArt({name, label, size = 32}: {name:string; label?:string;size?:number}) {
  const ext = (name.match(/\.([a-zA-Z0-9]{1,9})$/)?.[1] ?? label ?? "File").toUpperCase();
  return <span data-orbit-bencho="upload-dropzone" className="apollo-file-art" aria-hidden>
    <TransferFile size={size} f={{id:name,name,ext:ext.slice(0,4),size:0,tint:colors[ext] ?? palette.gray600}}/>
  </span>;
}

export function FolderArt({color, large=false}: {color?:string;large?:boolean}) {
  return <span className="apollo-folder-art" data-large={large} aria-hidden style={{"--folder-color":color} as CSSProperties}>
    <span data-orbit-bencho="folder"><BenchoFolder /></span>
  </span>;
}
