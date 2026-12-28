import { libraryCapabilities } from "@admetos/contracts";
import type { DriveItem } from "../../client/types";

export const mayPurge = (d: DriveItem) => allowed(d, "remove") || !!(d.trashedAt && d.space?.startsWith("team:") && !d.libraryRole);
type Ability = "arrange" | "remove" | "share";
export const allowed = (d: DriveItem, key: Ability) => !d.readOnly && (!d.libraryRole || libraryCapabilities(d.libraryRole)[key]);
