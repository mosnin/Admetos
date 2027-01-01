import { ExternalLink as JigExternalLink, FileText as JigFileText } from "@orbit/core/icons";
import { IconAction } from "../../components/actions";
import { useEffect, useState } from "react";
import type { DriveFileDetail, DriveItem, DriveOpener } from "../../client/types";
import { Button, Modal, Select } from "../../components/ui";
import { Menu } from "../../components/data";
import { useShell } from "../../shell";
import { useClient, useResource } from "../../lib/data";
import { displayBytes } from "./formats";
import "./products.css";

export type OpenedAction = {
  provider: string;
  file: string;
  version: string;
  grant: string;
};
type OpenProps = { item: DriveItem; changed: () => void; opened: (session: OpenedAction) => void };
type Request = OpenProps & { opener: DriveOpener; close: () => void };
function Confirm({ item, opener, close, changed, opened }: Request) {
  const { viewer } = useShell(),
    client = useClient();
  const [busy, wait] = useState(false),
    [error, fail] = useState(""),
    [days, duration] = useState<1 | 7>(1);
  const actor = { workspace: viewer?.workspace.id ?? "", person: viewer?.person.id ?? "" };
  const url = new URL(opener.url);
  const input = { actor, file: item.id, app: opener.app, action: opener.action ?? "", origin: url.origin, version: item.versionId ?? "" };
  const review = useResource(
    "files:viewer-action:" + JSON.stringify(input),
    (c) => (opener.action ? c.files({ op: "reviewFileAction", ...input }) : Promise.resolve(null)),
    "fresh",
  );
  const plan = review.data;
  const sending = plan?.action.access === "copy";
  const ready = opener.action
    ? !!plan && plan.action.url === url.href && plan.action.label === opener.label && plan.name === item.name
    : true;
  const ok = async () => {
    if (busy || !ready) return;
    wait(true);
    fail("");
    let grant = "";
    let issued = false;
    const tab = window.open("about:blank", "_blank");
    if (!tab) {
      fail("Allow Files to open a new tab for this app.");
      wait(false);
      return;
    }
    tab.opener = null;
    try {
      let destination = url;
      if (opener.action && plan && sending) {
        const result = await client.files({ op: "sendFileCopy", ...input, proof: plan.proof, expires: plan.expires });
        destination = new URL(result.url);
        const expected = new URL(url.href);
        expected.searchParams.set("admetosCopy", result.receipt);
        if (!/^fcr_[A-Za-z0-9]{24}$/.test(result.receipt) || expected.href !== destination.href) throw new Error();
      } else if (opener.action && plan) {
        const approved = await client.files({ op: "approveFileAction", ...input, days, proof: plan.proof, expires: plan.expires });
        grant = approved.grant;
        issued = !approved.reused;
        destination = new URL(approved.url);
        const base = new URL(destination);
        base.hash = "";
        if (
          !/^fga_[a-z0-9]{32}$/.test(grant) ||
          base.href !== url.href ||
          destination.hash !== "#admetosFile=" + grant ||
          (plan.existing && (grant !== plan.existing.id || !approved.reused || approved.expiresAt !== plan.existing.expiresAt))
        )
          throw new Error();
      } else {
        // A legacy opener gets the URN only and reads under its own permissions.
        const latest = await client.driveFile(item.id);
        const matches = await client.driveOpenWith(item.id);
        if (
          latest.item.versionId !== item.versionId ||
          latest.external ||
          latest.delivery?.denied.includes("apps") ||
          !matches.some((m) => !m.action && m.app === opener.app && m.url === opener.url && m.label === opener.label)
        )
          throw new Error();
      }
      if (tab.closed) throw new Error();
      tab.location.replace(destination.href);
      if (grant && plan && item.versionId) opened({ provider: plan.provider, file: item.id, version: item.versionId, grant });
      if (grant || sending) changed();
      close();
    } catch {
      if (!tab.closed) tab.close();
      let revoked = true;
      if (grant && issued)
        await client.files({ op: "disconnect", id: grant }).catch(() => {
          revoked = false;
        });
      fail(
        sending
          ? "The app couldn’t open. The copy may already be in App files. Retry this delivery or check there before starting another."
          : revoked
            ? "We couldn’t open this version. Check the app installation and your file permissions."
            : "Review access in Connected apps. The app could not open, and its access may still be active.",
      );
    } finally {
      wait(false);
    }
  };
  return (
    <Modal
      open
      title={opener.action ? opener.label : "Open in " + opener.label + "?"}
      onClose={() => {
        if (!busy) close();
      }}
      footer={
        <>
          <Button disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} disabled={!ready || (!!error && !sending)} onClick={() => void ok()}>
            {sending
              ? error
                ? "Retry delivery"
                : "Send copy and open"
              : plan?.existing
                ? "Open with existing access"
                : opener.action
                  ? "Allow and open"
                  : "Open app"}
          </Button>
        </>
      }
    >
      <div className="product-review">
        <div className="product-from">
          <JigExternalLink aria-hidden size={18} />
          <div>
            <strong>{plan?.provider ?? opener.app}</strong>
            <small>{url.origin}</small>
          </div>
          <span>{viewer?.workspace.name}</span>
        </div>
        <section className="product-object">
          <JigFileText aria-hidden />
          <div>
            <strong dir="auto">{item.name}</strong>
            {plan && (
              <small>
                Version {plan.version} · {displayBytes(plan.bytes)}
              </small>
            )}
          </div>
        </section>
        {opener.action ? (
          plan && ready ? (
            <>
              <div>
                <h3>From {plan.provider}</h3>
                <p dir="auto">{plan.action.purpose}</p>
              </div>
              {sending ? (
                <div>
                  <h3>Send an independent copy</h3>
                  <p>
                    {plan.provider} and workspace managers can access the new attachment in App files. The original, its history and later
                    changes stay private to the current audience.
                  </p>
                  <p>
                    Opening the app starts a 15-minute review. Closing it or disconnecting the app leaves the copy in Files. Your original
                    stays open here.
                  </p>
                </div>
              ) : (
                <>
                  <div>
                    <h3>{plan.action.access === "edit" ? "Read and save changes" : "Read this version"}</h3>
                    <p>
                      {plan.action.access === "edit"
                        ? "The app can download the original and publish new versions. It can also read future changes."
                        : "The app can download the selected version. Files will keep that revision until you release it after access ends."}{" "}
                      No other files or folders are included.
                    </p>
                  </div>
                  {plan.action.creates && (
                    <p>The app can offer a separate edited file. You’ll review the folder and audience before saving it.</p>
                  )}
                  {plan.existing ? (
                    <div>
                      <h3>Already connected</h3>
                      <p>
                        This action has access until{" "}
                        <time dateTime={plan.existing.expiresAt}>{new Date(plan.existing.expiresAt).toLocaleString()}</time>. Reopening
                        keeps that deadline.
                      </p>
                    </div>
                  ) : (
                    <label>
                      Allow access for
                      <Select value={days} onValueChange={(nextValue) => duration(nextValue === "7" ? 7 : 1)} disabled={busy}>
                        <option value="1">1 day</option>
                        <option value="7">7 days</option>
                      </Select>
                    </label>
                  )}
                  <p>
                    Stop access in Files settings → Connected apps. The app may keep copies it already downloaded. Your file stays open
                    here.
                  </p>
                </>
              )}
            </>
          ) : review.status === "loading" ? (
            <p role="status">Checking the action and file…</p>
          ) : (
            <p role="alert">This action is unavailable. Ask the file owner or manager to check the app and sharing permissions.</p>
          )
        ) : (
          <p>
            The app will receive the file’s Admetos identifier and use its existing permissions. No new access will be granted. Your file
            stays open here.
          </p>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </Modal>
  );
}

export function OpenWith({ item, changed, opened }: OpenProps) {
  const [selected, choose] = useState<DriveOpener>();
  const r = useResource("drive:open-with:" + item.id + ":" + item.versionId, (c) => c.driveOpenWith(item.id));
  const apps = (r.error ? [] : (r.data ?? [])).filter((o) => {
    if (o.app === "drive" || !URL.canParse(o.url)) return false;
    const u = new URL(o.url);
    return u.protocol === "https:" && !u.username && !u.password;
  });
  if (!apps.length && !selected) return null;
  return (
    <>
      <Menu
        label="Open with"
        items={apps.map((o) => ({
          label: o.action ? o.label + " · " + o.app : "Open in " + o.label,
          onSelect: () => choose(o),
        }))}
        trigger={({ open, toggle, ref }) => (
          <Button ref={ref} size="sm" aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
            Open with
          </Button>
        )}
      />
      {selected && <Confirm item={item} opener={selected} close={() => choose(undefined)} changed={changed} opened={opened} />}
    </>
  );
}

type NoticeProps = {
  action: OpenedAction;
  file: DriveFileDetail;
  previous: (version: string) => void;
  dismiss: () => void;
  changed: () => void;
};

// The editor runs in its own origin and cannot message back a file name
// or claim a save. Only the verified Files detail can announce a version.
export function OpenedActionNotice({ action, file, previous, dismiss, changed }: NoticeProps) {
  const client = useClient();
  const [confirm, ask] = useState(false);
  const [busy, wait] = useState(false);
  const [error, report] = useState(false);
  const [ended, finish] = useState(false);
  const refs = useResource("files:launched:" + action.grant, (c) => c.files({ op: "apps", file: action.file }), "fresh");
  const { reload } = refs;
  const connection = refs.data?.find((r) => r.grant.id === action.grant && r.file.id === action.file);
  const expires = connection?.grant.expiresAt;
  useEffect(() => {
    const check = () => {
      if (!document.hidden) reload();
    };
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    const expiry = expires ? window.setTimeout(reload, Math.max(1500, Date.parse(expires) - Date.now() + 500)) : undefined;
    return () => {
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
      window.clearTimeout(expiry);
    };
  }, [reload, expires]);
  const prior = file.versions.find((r) => r.id === action.version && !r.current);
  const revoke = async () => {
    if (busy || !connection) return;
    wait(true);
    report(false);
    try {
      await client.files({ op: "disconnect", id: action.grant });
      finish(true);
      ask(false);
      changed();
      reload();
    } catch {
      report(true);
      reload();
    } finally {
      wait(false);
    }
  };
  if (refs.status === "loading") return null;
  return (
    <section className="files-tool-access" aria-label="Opened in a connected app">
      <div role="status">
        <strong dir="auto">{action.provider}</strong>
        <span>
          {ended ? (
            "Access stopped for this connection"
          ) : refs.error ? (
            "Couldn’t check app access"
          ) : !connection || !expires ? (
            "Connection no longer listed"
          ) : (
            <>
              {connection.grant.action === "edit" ? "Read and save" : "Read only"} until{" "}
              <time dateTime={expires}>{new Date(expires).toLocaleString()}</time>
            </>
          )}
          {prior && " · Version " + file.version + " is now open"}
        </span>
      </div>
      {prior && (
        <Button size="sm" onClick={() => previous(prior.id)}>
          View version {prior.version}
        </Button>
      )}
      {refs.error && !ended && (
        <Button size="sm" onClick={reload}>
          Check access
        </Button>
      )}
      {connection && !ended && (
        <Button
          size="sm"
          onClick={() => {
            report(false);
            ask(true);
          }}
        >
          Stop this access
        </Button>
      )}
      <IconAction type="button" className="files-glyph" onClick={dismiss} aria-label="Dismiss app notice">
        ×
      </IconAction>
      {confirm && connection && (
        <Modal
          open
          title="Stop this app connection?"
          onClose={() => {
            if (!busy) ask(false);
          }}
          footer={
            <>
              <Button disabled={busy} onClick={() => ask(false)}>
                Cancel
              </Button>
              <Button variant="danger" loading={busy} onClick={() => void revoke()}>
                Revoke access
              </Button>
            </>
          }
        >
          <div className="product-review">
            <p>
              <bdi>{action.provider}</bdi> will lose this connection to <bdi>{file.item.name}</bdi>. Any unsaved changes in the app may need
              to be saved separately.
            </p>
            <p>Files will remove this connection’s app fields. Other connections and previously downloaded copies are unaffected.</p>
            {error && <p role="alert">Couldn’t confirm the change. Check the connection and try again.</p>}
          </div>
        </Modal>
      )}
    </section>
  );
}
