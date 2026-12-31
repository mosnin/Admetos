import type { DriveCaller, DriveService, FileLinkCard, FileRecipient, FileWorkBinding, FilesPickerAnswer } from "@admetos/contracts";
import type { DriveOpener } from "../../src/client/types";
import type { PeopleNames } from "../shapes";
import type { LinkService } from "./link-service";

type MemberMethod = Exclude<keyof DriveService, keyof LinkService>;
type Label = { id: string; name: string };
export type People = () => Promise<PeopleNames>;
export type Openers = (urn: string, mediaType: string) => Promise<DriveOpener[] | null>;
export type Recipient = (input: FileRecipient) => Promise<FilesPickerAnswer | null>;
export type Card = (urn: string) => Promise<FileLinkCard | null>;
export type Tasks = Partial<FileWorkBinding>;

/** Narrow the Worker binding at each call site. The binding itself stays
 * intact because Workers RPC methods need their original receiver. A
 * route never receives the raw session record. */
export type MemberRoute<M extends MemberMethod> = {
  drive: Pick<DriveService, M>;
  c: DriveCaller;
  viewer: Label;
  workspace: Label;
  people: People;
  seg: string[];
  url: URL;
};
