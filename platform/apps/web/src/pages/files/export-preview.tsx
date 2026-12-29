import { useRef, useState } from "react";
import type { FilesCommand } from "@admetos/contracts";
import { useClient } from "../../lib/data";
import { Button, Modal } from "../../components/ui";
import { ClientError } from "../../client/port";

type Request = Extract<FilesCommand, { op: "exportPreview" }>;
/** The preview already has the bytes. Verify the exact saved source again
 * without downloading it twice, and stop if its window closed meanwhile. */
export function ExportPreview({ request, save }: { request: Request; save: () => void }) {
  const client = useClient();
  const button = useRef<HTMLButtonElement>(null);
  const [pending, wait] = useState(false);
  const [message, tell] = useState("");
  const track = request.target.kind === "captions";
  async function check() {
    const current = button.current;
    if (pending || !current) return;
    wait(true);
    try {
      const result = await client.files(request);
      if (!result.ok) throw new Error();
      if (button.current === current && current.isConnected) save();
    } catch (error) {
      tell(
        track && error instanceof ClientError && error.code === "conflict"
          ? "These captions have changed. Reopen the recording to export the latest track."
          : "Couldn’t confirm access to this version. Check your connection, reopen the file and review its sharing settings.",
      );
    } finally {
      wait(false);
    }
  }
  return (
    <>
      <Button size="sm" ref={button} variant={track ? "ghost" : "secondary"} loading={pending} onClick={() => void check()}>
        {track ? "Export VTT" : "Export PDF"}
      </Button>
      {message && (
        <Modal open title="Export unavailable" onClose={() => tell("")} footer={<Button onClick={() => tell("")}>Done</Button>}>
          <p role="alert">{message}</p>
        </Modal>
      )}
    </>
  );
}
