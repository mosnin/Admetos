import type { FilesCommand } from "@admetos/contracts";

// Shared between the browser client and its Worker. Keep contracts
// type-only here so command validation stays on the server.
const editorRoutes = {
  coedit: { op: "coSync", max: 13 * 1024 * 1024 },
  drafts: { op: "saveDraft", max: 16 * 1024 * 1024 },
  live: { op: "liveSync", max: 1024 * 1024 },
  captions: { op: "updateTrack", max: 320 * 1024 },
} as const satisfies Record<string, { op: FilesCommand["op"]; max: number }>;

export type EditorRoute = (typeof editorRoutes)[keyof typeof editorRoutes];

export function editorRoute(segment?: string): EditorRoute | undefined {
  if (segment && Object.hasOwn(editorRoutes, segment)) return editorRoutes[segment as keyof typeof editorRoutes];
  return undefined;
}

const paths = new Map<string, string>(Object.entries(editorRoutes).map(([segment, { op }]) => [op, "/api/drive/" + segment]));
export const filesCommandPath = (operation: FilesCommand["op"]) => paths.get(operation) ?? "/api/drive/actions";
