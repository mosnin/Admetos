import { RowAction } from "../../../components/actions";
import { useEffect, useState } from "react";
import { Button, CheckField, TextControl } from "../../../components/ui";
import { download } from "./local-view";
import { fingerprint, LocalError, newKey, publicFor } from "./transport";

type Run = (label: string, work: (signal: AbortSignal) => Promise<void>) => void;
type Key = { publicKey: string; secret: Blob };
type Props = {
  busy: boolean;
  run: Run;
  recipient: string;
  set: (s: string) => void;
  recovery: boolean;
  backup: string;
  recover: (v: boolean) => void;
  second: (s: string) => void;
};
function PublicKey({ label, value, disabled, set }: { label: string; value: string; disabled: boolean; set: (s: string) => void }) {
  const [issue, warn] = useState(false);
  return (
    <label>
      {label}
      <TextControl
        rows={2}
        disabled={disabled}
        value={value}
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        maxLength={4096}
        placeholder="age1…"
        onChange={(e) => {
          const v = e.currentTarget.value.trim();
          const secret = /SECRET|private|^#/i.test(v);
          warn(secret);
          set(secret ? "" : v);
        }}
      />
      {issue && <p role="alert">Paste a public recipient beginning with age1. Keep the identity file private.</p>}
    </label>
  );
}
export default function Recipients({ run, busy, recipient, set, recovery, backup, recover, second }: Props) {
  const [issued, keep] = useState<Key>(),
    [mode, choose] = useState<"start" | "file" | "public">("start");
  const [identity, mark] = useState<{recipient:string; value:string}>();
  const print = identity && mode !== "public" && identity.recipient === recipient ? identity.value : "";
  useEffect(() => {
    let stale = false;
    if (recipient && mode !== "public")
      void fingerprint(recipient).then((v) => {
        if (!stale) mark({recipient,value:v});
      });
    return () => {
      stale = true;
    };
  }, [recipient, mode]);
  function create() {
    run("Creating a private identity…", async (signal) => {
      const pair = await newKey(signal);
      signal.throwIfAborted();
      keep(pair);
    });
  }
  function verify(file: File) {
    run("Checking the identity on this device…", async (signal) => {
      const publicKey = await publicFor(file, signal);
      signal.throwIfAborted();
      if (issued && issued.publicKey !== publicKey) throw new LocalError("This is a different identity. Choose the key you just saved.");
      set(publicKey);
      keep(undefined);
      choose("file");
    });
  }
  const reset = () => {
    set("");
    keep(undefined);
    choose("start");
  };
  return (
    <div className="files-age-panel">
      <strong>Who can open the copy?</strong>
      {issued ? (
        <>
          <p>
            Download your private identity and back it up somewhere safe outside Files. Anyone with it can open your encrypted files. Admetos
            can’t restore a lost key.
          </p>
          <Button onClick={() => download(issued.secret, "Files identity.key")} disabled={busy}>
            Download private key
          </Button>
        </>
      ) : null}
      {mode === "start" && !issued ? (
        <div className="files-age-keys">
          <Button onClick={create} disabled={busy}>
            Create a key
          </Button>
          <Button onClick={() => choose("file")} disabled={busy}>
            Use my key
          </Button>
          <Button onClick={() => choose("public")} disabled={busy}>
            Public recipient
          </Button>
        </div>
      ) : (
        <>
          {mode === "public" ? (
            <PublicKey label="Recipient public key" disabled={busy} value={recipient} set={set} />
          ) : !recipient ? (
            <label>
              {issued ? "Verify saved key" : "Select your private key"}
              <input
                disabled={busy}
                type="file"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) verify(file);
                }}
              />
            </label>
          ) : (
            <>
              <p role="status">Key verified on this device</p>
              <code dir="ltr">{print}</code>
              <Button
                size="sm"
                disabled={busy}
                onClick={() => download(new Blob([recipient + "\n"], { type: "text/plain" }), "Public recipient.txt")}
              >
                Save public recipient
              </Button>
            </>
          )}
          <RowAction type="button" className="files-age-switch" disabled={busy} onClick={reset}>
            Change key
          </RowAction>
        </>
      )}
      {recipient && (
        <>
          <CheckField className="files-protected-confirm" disabled={busy}
              checked={recovery}
              onChange={(e) => {
                recover(e.target.checked);
                second("");
              }} label="Add a second key for recovery" />
          {recovery && (
            <>
              <PublicKey label="Recovery public key" value={backup} disabled={busy} set={second} />
              <p>Either private key can open this copy. Use a different key of the same type.</p>
            </>
          )}
        </>
      )}
    </div>
  );
}
