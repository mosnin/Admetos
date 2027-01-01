import { Lock as JigLock } from "@orbit/core/icons";
import { useEffect, useRef, useState, useEffectEvent } from "react";
import { Link } from "react-router";
import { Button, CheckField, Input, Modal } from "../../../components/ui";
import { useClient } from "../../../lib/data";
import { useShell } from "../../../shell";
import { ClientError } from "../../../client/port";
import type { DriveItem } from "../../../client/types";
import { linkPath } from "../attachments";
import { displayBytes, isValidName } from "../formats";
import Recipients from "./recipients";
import { check, decrypt, LocalError, picker, review, type Review } from "./transport";
import LocalView from "./local-view";
import "../protected.css";
import "./layout.css";

type Props = { cloud?: DriveItem; close: () => void; saved: () => void };
const problem = (e: unknown) => {
  if (e instanceof LocalError) return e.message;
  if (e instanceof ClientError) {
    if (e.code === "pending") return "The encrypted copy is awaiting inspection. Check your uploads before trying again.";
    if (e.code === "blocked") return "The scanner blocked this file.";
    if (e.code === "too_large" || e.code === "full" || e.code === "unpaid") return "Check your available storage and upload limit.";
    if (e.code === "forbidden" || e.code === "unauthenticated" || e.code === "not_found")
      return "Check your account, the original version and your permission to download and keep a copy on this device.";
  }
  return "Couldn’t finish. Check your connection and the original file, then try again.";
};
export default function Encryption({ cloud, close, saved }: Props) {
  const { viewer } = useShell(),
    client = useClient();
  const [actor] = useState(() => ({ person: viewer?.person.id ?? "", workspace: viewer?.workspace.id ?? "" }));
  const same = !!viewer && viewer.person.id === actor.person && viewer.workspace.id === actor.workspace;
  const encrypted = cloud?.mediaType === "application/x-age";
  const [mode, choose] = useState<"encrypt" | "decrypt" | "rotate">(encrypted ? "decrypt" : "encrypt");
  const [file, pick] = useState<File>(),
    [key, identity] = useState<File>();
  const [recipient, set] = useState(""),
    [recovery, recover] = useState(false),
    [backup, second] = useState("");
  const [name, rename] = useState("Private file.age"),
    [allowed, enable] = useState<boolean>();
  const [busy, wait] = useState(false),
    [error, fail] = useState(""),
    [progress, tell] = useState("");
  const [plan, stage] = useState<Review>(),
    [confirmed, confirm] = useState(false);
  const [opened, show] = useState<ArrayBuffer>(),
    [done, finish] = useState<DriveItem | string>();
  const [reset, clearInputs] = useState(0);
  const ctl = useRef<AbortController | null>(null),
    clear = useRef<ArrayBuffer | null>(null);
  function clearData() {
    if (clear.current) new Uint8Array(clear.current).fill(0);
    clear.current = null;
    ctl.current?.abort();
    ctl.current = null;
  }
  const context = (signal: AbortSignal) => ({
    actor,
    client,
    cloud,
    signal,
    progress: (text: string) => {
      if (!signal.aborted) tell(text);
    },
  });
  const checkAccess = useEffectEvent((signal: AbortSignal) => check(context(signal)));
  const dismiss = useEffectEvent(close);
  useEffect(() => {
    const ac = new AbortController();
    void checkAccess(ac.signal)
      .then((v) => {
        if (!ac.signal.aborted) enable(v.enabled);
      })
      .catch((e) => {
        if (!ac.signal.aborted) fail(problem(e));
      });
    const leave = () => {
      clearData();
      dismiss();
    };
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      ac.abort();
      clearData();
    };
  }, []);
  useEffect(() => {
    if (!same) dismiss();
  }, [same]);
  useEffect(() => {
    if (busy || done) return;
    let timer: number;
    const start = () => {
      clearTimeout(timer);
      timer = window.setTimeout(
        () => {
          clearData();
          dismiss();
        },
        5 * 60 * 1000,
      );
    };
    const events = ["keydown", "pointerdown", "scroll"] as const;
    for (const name of events) window.addEventListener(name, start, true);
    start();
    return () => {
      clearTimeout(timer);
      for (const name of events) window.removeEventListener(name, start, true);
    };
  }, [busy, opened, plan, key, recipient, done]);
  // A cloud preview is held only while this account still has access.
  useEffect(() => {
    if (!cloud || !opened) return;
    const ac = new AbortController();
    const verify = () => {
      void checkAccess(ac.signal).catch(() => {
        if (ac.signal.aborted) return;
        clearData();
        dismiss();
      });
    };
    const timer = setInterval(verify, 45000);
    window.addEventListener("focus", verify);
    return () => {
      ac.abort();
      clearInterval(timer);
      window.removeEventListener("focus", verify);
    };
  }, [opened, cloud]);
  if (!same) return null;
  const saving = mode !== "decrypt",
    needsKey = mode !== "encrypt";
  const valid =
    !!(cloud || file) &&
    (!needsKey || !!key) &&
    (!saving ||
      (allowed &&
        !!recipient &&
        (!recovery || !!backup) &&
        isValidName(name) &&
        /.\.age$/i.test(name.trim()) &&
        !/[\u202a-\u202e\u2066-\u2069]/.test(name)));
  const home = viewer.workspace.personal ? "My files" : "Only me";
  function run(label: string, work: (signal: AbortSignal) => Promise<void>, continuePlan = false) {
    if (busy) return;
    if (!continuePlan) {
      ctl.current?.abort();
      ctl.current = new AbortController();
    }
    const signal = ctl.current!.signal;
    wait(true);
    fail("");
    tell(label);
    void work(signal)
      .catch((e) => {
        if (signal.aborted) return;
        if (continuePlan) {
          stage(undefined);
          confirm(false);
          resetKeys();
        }
        if (!(e instanceof DOMException && e.name === "AbortError")) fail(problem(e));
      })
      .finally(() => {
        if (!signal.aborted) {
          wait(false);
          tell("");
        }
      });
  }
  function resetKeys() {
    identity(undefined);
    set("");
    second("");
    recover(false);
    clearInputs((v) => v + 1);
  }
  function change(next: typeof mode) {
    clearData();
    pick(undefined);
    resetKeys();
    fail("");
    choose(next);
  }
  function prepare() {
    if (!valid) return;
    run("Preparing the encrypted copy…", async (signal) => {
      const recipients = recovery ? [recipient, backup] : [recipient];
      const job = mode === "rotate" ? { kind: "rotate" as const, key: key!, recipients } : { kind: "encrypt" as const, recipients };
      const result = await review(context(signal), job, name.trim(), file);
      signal.throwIfAborted();
      stage(result);
      resetKeys();
    });
  }
  function upload() {
    if (!plan || !confirmed) return;
    run(
      "Encrypting on this device…",
      async (signal) => {
        const result = await plan.upload();
        signal.throwIfAborted();
        stage(undefined);
        pick(undefined);
        finish(result);
        saved();
      },
      true,
    );
  }
  function open(disk = false) {
    if (!valid || !key) return;
    run("Verifying this file locally…", async (signal) => {
      const output = disk && picker ? await picker({ suggestedName: "Decrypted file.bin" }) : undefined;
      signal.throwIfAborted();
      const bytes = await decrypt(context(signal), key, file, output);
      if (signal.aborted) {
        if (bytes) new Uint8Array(bytes).fill(0);
        return;
      }
      resetKeys();
      pick(undefined);
      if (bytes) {
        clear.current = bytes;
        show(bytes);
      } else finish("Saved on this device. Add the original file extension before opening it.");
    });
  }
  const title = done
    ? "File saved"
    : opened
      ? "Local preview"
      : plan
        ? "Review encrypted copy"
        : mode === "rotate"
          ? "Change recipients"
          : mode === "decrypt"
            ? "Open encrypted file"
            : "Encrypted file";
  return (
    <div
      onDragOver={(e) => e.stopPropagation()}
      onDrop={(e) => {
        e.stopPropagation();
        if (!(e.target instanceof HTMLInputElement && e.target.type === "file")) e.preventDefault();
      }}
    >
      <Modal
        open
        title={title}
        wide={!!opened}
        onClose={close}
        footer={
          <>
            <Button onClick={close}>{done ? "Done" : opened ? "Close preview" : "Cancel"}</Button>
            {done ? (
              typeof done !== "string" && (
                <Link className="embed-open" onClick={close} to={linkPath({ id: done.id, workspace: actor.workspace })}>
                  Open in Files
                </Link>
              )
            ) : opened ? null : plan ? (
              <>
                <Button
                  disabled={busy}
                  onClick={() => {
                    clearData();
                    plan.close();
                    stage(undefined);
                    confirm(false);
                  }}
                >
                  Back
                </Button>
                <Button variant="primary" loading={busy} disabled={!confirmed} onClick={upload}>
                  Upload encrypted copy
                </Button>
              </>
            ) : saving ? (
              <Button variant="primary" loading={busy} disabled={!valid} onClick={prepare}>
                Review copy
              </Button>
            ) : (
              <>
                {picker && (
                  <Button disabled={busy || !valid} onClick={() => open(true)}>
                    Save decrypted file
                  </Button>
                )}
                <Button loading={busy} disabled={!valid} variant="primary" onClick={() => open()}>
                  Preview locally
                </Button>
              </>
            )}
          </>
        }
      >
        <div className="files-protected files-age">
          {error && <p role="alert">{error}</p>}
          {progress && <p role="status">{progress}</p>}
          {done ? (
            <div className="files-age-panel" role="status">
              {typeof done === "string" ? (
                done
              ) : (
                <>
                  <strong>{done.name}</strong>
                  <p>
                    Saved to {home} in {viewer.workspace.name}. Keep a separate backup of the private key. Share the encrypted copy through Files
                    with people who have a matching identity.
                  </p>
                </>
              )}
            </div>
          ) : opened ? (
            <LocalView bytes={opened} />
          ) : plan ? (
            <>
              <div className="files-age-panel">
                <strong>
                  {plan.name} · {displayBytes(plan.bytes)}
                </strong>
                <p>
                  {viewer.workspace.name} / {plan.personal ? "My files" : "Only me"} · Visible only to you until shared.
                </p>
                <p>{plan.summary}</p>
                {plan.prints.map((v, i) => (
                  <div key={i}>
                    <p>{i ? "Recovery" : "Recipient"} key fingerprint</p>
                    <code dir="ltr">{v}</code>
                  </div>
                ))}
              </div>
              <p>
                Verify fingerprints with each recipient over a trusted channel. Each can open this copy independently. Anyone with access can see
                the name, size and activity. The contents stay hidden from scanners, search and connected apps.
              </p>
              {mode === "rotate" && <p>The original stays available. Changing keys here won’t revoke earlier copies.</p>}
              <CheckField className="files-protected-confirm" checked={confirmed} disabled={busy} onChange={(e) => confirm(e.target.checked)} label="I’ve checked the keys and understand that Admetos can’t recover the contents." />
            </>
          ) : (
            <>
              {(!cloud || encrypted) && (
                <div className="files-age-tabs" role="group" aria-label="Choose action">
                  {cloud ? (
                    <>
                      <Button aria-pressed={mode === "decrypt"} disabled={busy} onClick={() => change("decrypt")}>
                        Open with key
                      </Button>
                      <Button aria-pressed={mode === "rotate"} disabled={busy || !allowed} onClick={() => change("rotate")}>
                        Change recipients
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button aria-pressed={saving} disabled={busy} onClick={() => change("encrypt")}>
                        Encrypt and upload
                      </Button>
                      <Button aria-pressed={!saving} disabled={busy} onClick={() => change("decrypt")}>
                        Open from device
                      </Button>
                    </>
                  )}
                </div>
              )}
              {allowed === false && (saving || cloud) && (
                <p role="status">
                  Encrypted uploads are restricted. An administrator can review Devices and transfers. Existing files can still be opened with a
                  key.
                </p>
              )}
              <p>
                <JigLock aria-hidden size={15} />{" "}
                {saving
                  ? "Encrypt on this device before saving a new age file. Only the encrypted bytes leave this device."
                  : "Choose your private age identity. The key and opened contents stay on this device."}
              </p>
              {(!saving || allowed) && (
                <>
                  {cloud ? (
                    <strong>
                      {cloud.name} · {displayBytes(cloud.sizeBytes ?? 0)}
                    </strong>
                  ) : (
                    <label>
                      {saving ? "File to encrypt" : "Encrypted file on device"}
                      <input
                        key={mode}
                        type="file"
                        disabled={busy}
                        onChange={(e) => {
                          pick(e.target.files?.[0]);
                          fail("");
                        }}
                      />
                    </label>
                  )}
                  {needsKey && (
                    <label>
                      Private key for this file
                      <input
                        key={reset}
                        type="file"
                        disabled={busy}
                        onChange={(e) => {
                          identity(e.target.files?.[0]);
                          fail("");
                        }}
                      />
                    </label>
                  )}
                  {saving ? (
                    <>
                      <label>
                        Visible filename
                        <Input maxLength={255} disabled={busy} autoComplete="off" value={name} onChange={(e) => rename(e.target.value)} />
                      </label>
                      <p>
                        Choose a name ending in .age. The filename and size remain visible. This copy will go to {home} in{" "}
                        {viewer.workspace.name}.
                      </p>
                      <Recipients
                        key={reset}
                        busy={busy}
                        run={run}
                        recipient={recipient}
                        set={set}
                        recovery={recovery}
                        backup={backup}
                        recover={recover}
                        second={second}
                      />
                    </>
                  ) : (
                    <p>
                      Preview up to 32 MiB here.{" "}
                      {picker
                        ? "For larger files, save directly to a new location on this device. Choose a different file from the original or your key."
                        : "For larger files, use the age app on your computer."}{" "}
                      Only open trusted files. Encrypted contents haven’t been scanned.
                    </p>
                  )}
                </>
              )}
              <details>
                <summary>Supported keys and recovery</summary>
                <p>
                  Use a standard age v1 file and a single identity from age-keygen. New keys use the hybrid format. ASCII armor works up to 32
                  MiB. For passphrases, SSH or hardware keys use the age app. Back up private keys separately. This view clears after five
                  minutes of inactivity.
                </p>
              </details>
            </>
          )}
        </div>
      </Modal>
    </div>
  );
}
