import { driveUrn, type DriveFile, type DriveFolder, type DriveSpace } from "@admetos/contracts";
import { iso } from "./journal.js";

export type SpaceKind = DriveSpace["kind"];

export interface FileRow {
  delivery_epoch?: string | null;
  id: string;
  org_id: string;
  space_kind: SpaceKind;
  space_ref: string;
  folder_id: string | null;
  name: string;
  version: number;
  version_id: string;
  media_type: string;
  bytes: number;
  sha256: string;
  scan: "pending" | "clean" | "blocked";
  excerpt: string | null;
  thumbnail: number;
  /** Moved on by every change a person, agent or app makes; previews do not count. */
  revision: number;
  trashed_at: number | null;
  trashed_via: string | null;
  created_by_type: "user" | "agent" | "app" | "link";
  created_by: string;
  created_at: number;
  updated_at: number;
}

export interface FolderRow {
  meeting?: number;
  limited_id: string | null;
  id: string;
  org_id: string;
  space_kind: SpaceKind;
  space_ref: string;
  parent_id: string | null;
  name: string;
  trashed_at: number | null;
  trashed_via: string | null;
  created_at: number;
  updated_at?: number | null;
  created_by_type: "user" | "agent" | "app";
  created_by: string;
  remember_by?: string | null;
}

export function spaceOf(kind: SpaceKind, ref: string): DriveSpace {
  return kind === "workspace"
    ? { kind }
    : kind === "private"
      ? { kind, userId: ref }
      : kind === "team"
        ? { kind, teamId: ref }
        : { kind, appId: ref };
}

export function spaceKey(s: DriveSpace): { kind: SpaceKind; ref: string } {
  return { kind: s.kind, ref: s.kind === "workspace" ? "" : s.kind === "private" ? s.userId : s.kind === "team" ? s.teamId : s.appId };
}

export function fileView(r: FileRow): DriveFile {
  return {
    id: r.id,
    urn: driveUrn("file", r.id),
    orgId: r.org_id,
    space: spaceOf(r.space_kind, r.space_ref),
    folderId: r.folder_id,
    name: r.name,
    mediaType: r.media_type,
    bytes: r.bytes,
    sha256: r.sha256,
    version: r.version,
    versionId: r.version_id,
    scan: r.scan,
    trashedAt: r.trashed_at === null ? null : iso(r.trashed_at),
    createdBy: { type: r.created_by_type, id: r.created_by },
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
    excerpt: r.excerpt,
    thumbnail: r.thumbnail === 1,
  };
}

export function folderView(r: FolderRow): DriveFolder {
  return {
    ...(r.meeting ? { meeting: true as const } : {}),
    ...(r.limited_id ? { limited: r.id === r.limited_id ? ("root" as const) : ("child" as const) } : {}),
    id: r.id,
    urn: driveUrn("folder", r.id),
    orgId: r.org_id,
    space: spaceOf(r.space_kind, r.space_ref),
    parentId: r.parent_id,
    name: r.name,
    trashedAt: r.trashed_at === null ? null : iso(r.trashed_at),
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at ?? r.created_at),
    createdBy: { type: r.created_by_type, id: r.created_by },
    ...(r.remember_by ? { remembered: true as const } : {}),
  };
}
