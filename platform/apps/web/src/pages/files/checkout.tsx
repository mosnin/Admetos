import { InlineAction } from "../../components/actions";
import { useEffect, useRef, useState } from "react";
import { useClient } from "../../lib/data";
import { useShell } from "../../shell";
import { Button } from "../../components/ui";
import { displayBytes } from "./formats";
import {
  desktopEditingAvailable,
  DesktopIssue,
  type DesktopFile,
  localChanges,
  requestDesktopFile,
  saveDesktopFile,
} from "./checkout-disk";

export type CheckIn = { local: File; token: string; base: string; number: number; at: string; handle?: FileSystemFileHandle };
type Input = {
  id: string;
  name: string;
  enabled: boolean;
  token?: string;
  version?: { id: string; version: number; at: string; bytes: number };
  busy: boolean;
  review: (input: CheckIn) => void;
};
type Step = "Choosing" | "Saving" | "Checking";
type Saved = DesktopFile & { session: string };

export function useDesktopCheckout({ id, name, enabled, version, token, busy, review }: Input) {
  const client = useClient();
  const { viewer } = useShell();
  const who = viewer?.person.id,
    org = viewer?.workspace.id;
  const canUse = enabled && token && version && who && org && desktopEditingAvailable(name);
  const session = canUse ? JSON.stringify([id, name, who, org, token, version.id]) : "";
  const [saved, setSaved] = useState<Saved>();
  const [step, setStep] = useState<Step>();
  const [progress, setProgress] = useState(0);
  const [problem, report] = useState("");
  const [message, tell] = useState("");
  const pending = useRef<AbortController | null>(null);
  // Keep the handle only in this viewer, including while Details is hidden.
  // Changing account, file, lock or delivery permission drops it immediately.
  const [openSession, setOpenSession] = useState(session);
  if (openSession !== session) {
    setOpenSession(session);
    setSaved(undefined);
    setStep(undefined);
    tell("");
    report("");
  }
  useEffect(() => {
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [session]);
  if (!canUse || !version || !who || !org || !token) return null;
  const local = saved?.session === session ? saved : undefined;
  const base = version.id;
  async function valid() {
    const latest = await client.files({ op: "approvals", id });
    if (latest.version !== base || !latest.writable || latest.lock?.mode !== "checkout" || latest.lock.token !== token || !latest.lock.mine)
      throw new DesktopIssue("This check-out changed. Refresh the details before continuing.");
  }
  function run(kind: Step, work: (signal: AbortSignal) => Promise<void>) {
    if (pending.current || busy) return;
    const task = new AbortController();
    pending.current = task;
    report("");
    tell("");
    setProgress(0);
    setStep(kind);
    void work(task.signal)
      .catch((error) => {
        if (task.signal.aborted || error?.name === "AbortError") return;
        report(
          error instanceof DesktopIssue
            ? error.message
            : local
              ? "Couldn’t read that file. Save it, then choose it under Check in new version."
              : "Couldn’t save this version. Refresh the details or try the download link.",
        );
      })
      .finally(() => {
        if (pending.current === task) {
          pending.current = null;
          setStep(undefined);
        }
      });
  }
  const save = () =>
    run("Choosing", async (signal) => {
      const handle = await requestDesktopFile(name);
      signal.throwIfAborted();
      setStep("Saving");
      const copy = await saveDesktopFile(
        handle,
        name,
        version.bytes,
        async () => {
          await valid();
          signal.throwIfAborted();
          return client.driveStream(id, base, { person: who, workspace: org }, signal);
        },
        signal,
        (bytes) => {
          if (!signal.aborted) setProgress(bytes);
        },
      );
      signal.throwIfAborted();
      setSaved({ ...copy, session });
    });
  const compare = () =>
    run("Checking", async (signal) => {
      if (!local) return;
      await valid();
      signal.throwIfAborted();
      const doc = await localChanges(local, signal);
      signal.throwIfAborted();
      if (!doc) {
        tell("No changes found. Save your edits in the desktop app first.");
        return;
      }
      review({ local: doc, handle: local.handle, base, token, at: version.at, number: version.version });
    });
  return (
    <div className="files-desktop-edit" aria-label="Desktop editing" role="group">
      {local ? (
        <>
          <strong>{local.name}</strong>
          <p>Open this file in your desktop app, save it in place and return here. Review changes before uploading.</p>
          <Button size="sm" disabled={busy || !!step} onClick={compare}>
            Review local changes
          </Button>
          <InlineAction
            className="files-link"
            disabled={busy || !!step}
            onClick={() => {
              setSaved(undefined);
              report("");
              tell("The copy stays on your computer.");
            }}
          >
            Forget local file
          </InlineAction>
        </>
      ) : (
        <>
          <Button size="sm" disabled={busy || !!step} onClick={save}>
            Edit on computer
          </Button>
          <p>Choose a new file and keep this tab open. The copy stays on your computer.</p>
        </>
      )}
      {step && (
        <>
          <span role="status">
            {step === "Saving"
              ? progress === version.bytes
                ? "Verifying saved file…"
                : "Saving " + displayBytes(progress) + " of " + displayBytes(version.bytes)
              : step === "Checking"
                ? "Checking changes…"
                : "Choose where to save…"}
          </span>
          {step !== "Choosing" && (
            <InlineAction className="files-link" onClick={() => pending.current?.abort()}>
              Cancel {step === "Saving" ? "save" : "check"}
            </InlineAction>
          )}
        </>
      )}
      {problem && <p role="alert">{problem}</p>}
      {message && <p role="status">{message}</p>}
    </div>
  );
}
