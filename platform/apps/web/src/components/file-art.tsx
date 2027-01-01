import { File, Folder, fileGlyph } from "../../.apollo/build/controls";

export function FileArt({ name, size = 32 }: { name: string; label?: string; size?: number }) {
  return <span aria-hidden>{name ? fileGlyph(name) : <File size={size} />}</span>;
}

export function FolderArt({ large }: { color?: string; large?: boolean }) {
  return <Folder aria-hidden size={large ? 32 : 16} />;
}
