type Picker = { showDirectoryPicker?: (o: { mode: "readwrite" | "read" }) => Promise<FileSystemDirectoryHandle> };
export class ProgressProblem extends Error {}
export const supportsFolders = () => window.isSecureContext && typeof (window as Picker).showDirectoryPicker === "function";
export function pickFolder(readOnly: boolean) {
  return (window as Picker).showDirectoryPicker!({ mode: readOnly ? "read" : "readwrite" });
}
export const downloadFolder = (id: string) => "Admetos download " + id;
export const savedPart = (name: string) => /^(?:Admetos download [a-f0-9]{16}|part-[0-9]{4}\.admetos-part)$/i.test(name);
