import { useEffect, useState } from "react";
import type { FileRecipient, FilesPickerAnswer } from "@admetos/contracts";
import type { DriveItem } from "../../client/types";
import { ClientError } from "../../client/port";
import { Button, Modal } from "../../components/ui";
import { useClient } from "../../lib/data";
import { displayBytes } from "./formats";

type Intent = { target: FileRecipient; request: string };

/** Never use an unverified URL as a postMessage destination, even on cancel. */
export function pickerIntent(query: URLSearchParams, workspace: string): Intent | null {
  const mode = query.get("pick");
  const app = query.get("app") ?? "";
  const origin = query.get("origin") ?? "";
  const request = query.get("request") ?? "";
  if (
    (mode !== "copy" && mode !== "reference") ||
    !workspace ||
    workspace !== query.get("workspace") ||
    !/^[a-z][a-z0-9-]{1,39}$/.test(app) ||
    !/^[a-zA-Z0-9_-]{22,80}$/.test(request) ||
    origin.length > 512 ||
    !URL.canParse(origin)
  )
    return null;
  const url = new URL(origin);
  if (url.protocol !== "https:" || url.origin !== origin) return null;
  return { target: { app, origin, workspace, mode }, request };
}

function matches(a: FileRecipient, b: FileRecipient) {
  return a.app === b.app && a.workspace === b.workspace && a.mode === b.mode && a.origin === b.origin;
}

export function useFilePicker(query: URLSearchParams, workspace: string) {
  const client = useClient();
  const intent = pickerIntent(query, workspace);
  const [verified, setVerified] = useState<{ key: string; answer: FilesPickerAnswer | null }>();
  const [item, setItem] = useState<DriveItem>();
  const [tracking, setTracking] = useState<"latest" | "keep">("keep");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const key = JSON.stringify(intent);
  useEffect(() => {
    setItem(undefined);
    setDone(false);
    setError("");
    if (!intent || !window.opener || window.opener.closed) {
      setVerified({ key, answer: null });
      return;
    }
    let live = true;
    void client.drivePicker(intent.target).then(
      (answer) => {
        if (live) setVerified({ key, answer: matches(intent.target, answer) ? answer : null });
      },
      () => {
        if (live) setVerified({ key, answer: null });
      },
    );
    return () => {
      live = false;
    };
  }, [key, client]);
  const target = verified?.key === key ? verified.answer : null;
  const choose =
    target && !done
      ? (file: DriveItem) => {
          setError("");
          setTracking(file.readOnly ? "latest" : "keep");
          setItem(file);
        }
      : undefined;
  const back = (answer?: FilesPickerAnswer) => {
    if (!target || !intent || (answer && !matches(target, answer))) return;
    if (window.opener && !window.opener.closed) {
      window.opener.postMessage(
        { type: "admetos.files.selection", request: intent.request, workspace, app: target.app, mode: target.mode, file: answer?.file ?? null },
        target.origin,
      );
    }
    setDone(true);
    setItem(undefined);
    window.close();
  };
  const send = async () => {
    if (!intent || !target || !item || !item.versionId || busy) return;
    if (!window.opener || window.opener.closed) {
      setError("The requesting window closed. Choose the file again from the connected app.");
      return;
    }
    setBusy(true);
    try {
      // Recheck installation, workspace, file access and the exact displayed
      // version immediately before returning the result.
      const answer = await client.drivePicker({
        ...intent.target,
        file: { id: item.id, versionId: item.versionId, ...(target.mode === "reference" ? { tracking } : {}) },
      });
      if (!answer.file || !matches(answer, target)) throw new Error("Recipient changed");
      back(answer);
    } catch (e) {
      setError(
        e instanceof ClientError && e.code === "conflict"
          ? "This version changed. Reopen the file and try again."
          : "Unable to send the file. Check your workspace and app permissions.",
      );
    } finally {
      setBusy(false);
    }
  };
  const banner =
    !query.has("pick") || done ? null : (
      <div role="status" className="files-pick">
        {target ? (
          <>
            <div>
              <strong>Choose a file for {target.name}</strong>
              <span>
                {target.origin} · {target.mode === "copy" ? "Send a separate copy" : "Use an existing file"}
              </span>
            </div>
            <Button size="sm" onClick={() => back()}>
              Cancel
            </Button>
          </>
        ) : verified?.key === key ? (
          "This app couldn’t be verified in the current workspace. Open the picker again from a connected app."
        ) : (
          "Checking the connected app…"
        )}
      </div>
    );
  const confirm =
    target && item ? (
      <Modal
        open
        title={target.mode === "copy" ? "Send a copy to " + target.name + "?" : "Use this file in " + target.name + "?"}
        onClose={() => {
          if (!busy) setItem(undefined);
        }}
        footer={
          <>
            <Button disabled={busy} onClick={() => setItem(undefined)}>
              Cancel
            </Button>
            <Button loading={busy} variant="primary" onClick={() => void send()}>
              {target.mode === "copy" ? "Send copy" : "Use file"}
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-[13px] break-words">
          <p className="font-medium">
            {item.name} · {displayBytes(item.sizeBytes ?? 0)}
          </p>
          {target.mode === "reference" && (
            <fieldset className="files-choice">
              <legend>When the original changes</legend>
              <label>
                <input type="radio" name="reference" checked={tracking === "latest"} onChange={() => setTracking("latest")} /> Follow latest
              </label>
              <label>
                <input
                  type="radio"
                  name="reference"
                  disabled={item.readOnly}
                  checked={tracking === "keep"}
                  onChange={() => setTracking("keep")}
                />{" "}
                Keep this version
              </label>
              {item.readOnly ? (
                <small>Only editors can keep versions.</small>
              ) : (
                tracking === "keep" && (
                  <small>This version stays in workspace storage until released in Details or the file is permanently deleted.</small>
                )
              )}
            </fieldset>
          )}
          <p>
            {target.mode === "copy"
              ? "This creates an independent attachment for the app and workspace administrators. Later changes to your original won’t sync."
              : "The app receives file details and a reference. Opening it still requires access. Deleting the file or losing access can break this attachment."}
          </p>
          <p className="text-muted-foreground">{target.origin}</p>
          {error && (
            <p className="text-destructive" role="alert">
              {error}
            </p>
          )}
        </div>
      </Modal>
    ) : null;
  return { choose, banner, confirm };
}
