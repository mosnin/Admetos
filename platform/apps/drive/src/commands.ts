import { FilesCommand, type FilesContext, type FilesReply } from "@admetos/contracts";
import { accessReport, DriveError, updateGrant, type Drive, type Principal } from "./drive.js";

export async function command(d: Drive, p: Principal, input: FilesCommand, context: FilesContext = {}): Promise<FilesReply> {
  const parsed = FilesCommand.safeParse(input);
  if (p.kind !== "person" || !parsed.success) throw new DriveError("invalid", "Invalid Files action");
  const request = parsed.data;
  switch (request.op) {
    case "access":
      if (request.user && request.user !== p.userId && !context.memberRole) throw new DriveError("not_found", "Member unavailable");
      return accessReport(d, p, request.id, request.user && context.memberRole ? { userId: request.user, role: context.memberRole } : undefined);
    case "updateShare":
      return updateGrant(d, p, request.id, request.role, request.expiresAt);
  }
}
