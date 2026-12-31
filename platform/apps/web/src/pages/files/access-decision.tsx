import { useState } from "react";
import type { DriveRole, FilesInbox } from "@admetos/contracts";
import { useClient, useOnline } from "../../lib/data";
import { stamp } from "../../lib/format";
import { Button, Select } from "../../components/ui";
const names = { viewer: "Can view", commenter: "Can comment", editor: "Can edit" };
export const issuerHint = "Sign in again with a verified Admetos email to use account invitations.";

export function RoleChoice({
  role,
  set,
  edit,
  comment = true,
  label = "Invitation role",
}: {
  role: DriveRole;
  set: (r: DriveRole) => void;
  edit: boolean;
  comment?: boolean;
  label?: string;
}) {
  return (
    <label>
      Role
      <Select aria-label={label} value={role} onValueChange={(nextValue) => set(nextValue as DriveRole)}>
        <option value="viewer">Can view</option>
        {comment && <option value="commenter">Can comment</option>}
        {edit && <option value="editor">Can edit</option>}
      </Select>
    </label>
  );
}
export type Job = (work: () => Promise<unknown>, done?: () => void) => void;
export function Decision({ request, run, edit }: { edit: boolean; request: FilesInbox["requests"][number]; run: Job }) {
  const client = useClient(),
    online = useOnline();
  const [role, level] = useState<DriveRole>("viewer");
  return (
    <li>
      <div className="files-inbox-info">
        <b>{request.email}</b>
        <p>
          Requested “{names[request.role]}” for <strong dir="auto">{request.target.name}</strong> · {stamp(request.at)}
        </p>
        {request.note && <blockquote dir="auto">{request.note}</blockquote>}
        <small>Approving gives this account access for 30 days.</small>
      </div>
      <div className="files-inbox-buttons">
        <RoleChoice role={role} set={level} label="Approve role" comment={request.role !== "viewer"} edit={request.role === "editor" && edit} />
        <Button disabled={!online} size="sm" onClick={() => run(() => client.files({ op: "decideAccess", id: request.id, role: null }))}>
          Decline
        </Button>
        <Button
          disabled={!online}
          size="sm"
          variant="primary"
          onClick={() => run(() => client.files({ op: "decideAccess", id: request.id, role }))}
        >
          Approve
        </Button>
      </div>
    </li>
  );
}
