import { Lock as JigLock } from "@orbit/core/icons";
import { useState } from "react";
import type { DriveRole } from "@admetos/contracts";
import { useClient } from "../../lib/data";
import { Button, TextControl } from "../../components/ui";
import { useOrganizer } from "./organizer";
import { issuerHint, RoleChoice } from "./access-decision";
import { failed } from "./actions/feedback";

export function AskForAccess({ id, refresh }: { id: string; refresh: () => void }) {
  const client = useClient();
  const { inbox } = useOrganizer();
  const [role, level] = useState<DriveRole>("viewer"),
    [note, set] = useState(""),
    [success, sent] = useState(false),
    [warning, report] = useState("");
  const [busy, wait] = useState(false);
  return (
    <div className="files-access-blocked">
      <div className="files-form-stack">
        <JigLock aria-hidden size={32} />
        <h2>Item unavailable</h2>
        <p>Check the link or switch to an account with access.</p>
        {success ? (
          <p role="status">If the item is available for sharing, a manager will see your request. Check the Files inbox for a reply.</p>
        ) : !inbox.data?.verified ? (
          <p>{issuerHint}</p>
        ) : (
          <>
            <RoleChoice role={role} set={level} edit label="Requested access" />
            <label>
              Message (optional)
              <TextControl rows={2} maxLength={500} value={note} onChange={(e) => set(e.target.value)} />
            </label>
            <p>Your verified email will be visible to the people who can approve access.</p>
            <Button
              disabled={busy}
              loading={busy}
              variant="primary"
              onClick={async () => {
                wait(true);
                try {
                  await client.files({ op: "askAccess", id, role, note });
                  sent(true);
                  report("");
                } catch (e) {
                  report(failed(e, "Requesting access"));
                } finally {
                  wait(false);
                }
              }}
            >
              Request access
            </Button>
          </>
        )}
        {!!warning && <p role="alert">{warning}</p>}
        <Button onClick={refresh}>Check access</Button>
      </div>
    </div>
  );
}
