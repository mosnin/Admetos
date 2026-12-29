/** Signed-in Files context. Only the Admetos Web Worker calls this binding.
 * Session ids never cross the browser API and are never taken from a link. */
export interface FilesMembership {
  id: string;
  slug: string;
  name: string;
  personal: boolean;
  role: "owner" | "admin" | "member";
}

export interface FilesWorkspaceList {
  workspace: FilesMembership;
  workspaces: FilesMembership[];
}

export interface FilesIdentityRequest {
  session: string;
  person: string;
  workspace: string;
  email: string;
  list?: boolean;
}

export interface FilesIdentityBinding {
  resolve(request: FilesIdentityRequest): Promise<(FilesWorkspaceList & { verified: boolean }) | null>;
}

/** The store asks Accounts only about the actor of the current operation.
 * This binding never returns workspace lists, profiles or credentials. */
export type FilesAuthorityQuery = { org: string; id: string } & (
  { kind: "person"; session?: string } | { kind: "agent" } | { kind: "app"; client?: string }
);
export type FilesAuthorityReply =
  ({ kind: "person"; role: FilesMembership["role"]; personal: boolean } | { kind: "agent" } | { kind: "app"; personal: boolean }) | null;
export interface FilesAuthorityBinding {
  principal(request: FilesAuthorityQuery): Promise<FilesAuthorityReply>;
}
