// A solo workspace stores files in its workspace root. Only an organization
// has a separate Only me area. Do not describe workspace files as person-only.
export const personalRoot = (personal: boolean): "workspace" | "private" => (personal ? "workspace" : "private");
export const rootName = (personal: boolean) => (personal ? "My files" : "Only me");
export const personalReaders = "You and agents with Files access in this account";
export const personalAudience = personalReaders + " can open these files.";
export const workspaceAudience = (workspace: string) => workspace + " members can edit. Agents with Files access can open these files.";
