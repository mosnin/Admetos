import { useState } from "react";
import { Button } from "../../components/ui";
import type { FilePushDevice, FilePushTopics } from "../../client/port";
import { useClient, useOnline, useResource } from "../../lib/data";
import { useShell } from "../../lib/shell-context";

const scope = "/files-notifications/";
function supported() {
  return (
    typeof window !== "undefined" &&
    window.isSecureContext &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

async function activated(registration: ServiceWorkerRegistration) {
  if (registration.active) return;
  const pending = registration.installing ?? registration.waiting;
  if (!pending) throw new Error("unavailable");
  await new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => finish(false), 10000);
    const finish = (ok: boolean) => {
      window.clearTimeout(timer);
      pending.removeEventListener("statechange", check);
      if (ok) resolve();
      else reject(new Error("unavailable"));
    };
    const check = () => {
      if (pending.state === "activated" || pending.state === "redundant") finish(pending.state === "activated");
    };
    pending.addEventListener("statechange", check);
    check();
  });
}

export function DeviceAlerts() {
  const device = useResource("files:device", (c) => c.filePush(), "fresh");
  if (!device.data || device.error || (!device.data.available && !device.data.settings)) return null;
  return (
    <details className="files-device-alerts">
      <summary>Device alerts · {device.data.settings ? "On" : "Off"}</summary>
      <Subscription device={device.data} update={device.set} />
    </details>
  );
}

function Subscription({ device, update }: { device: FilePushDevice; update: (value: FilePushDevice) => void }) {
  const client = useClient(),
    online = useOnline();
  const { viewer } = useShell();
  const [busy, setBusy] = useState(false),
    [error, report] = useState(""),
    [done, status] = useState("");
  const [settings, save] = useState<FilePushTopics>(
    () =>
      device.settings ?? {
        mentions: true,
        requests: true,
        deadlines: !viewer?.workspace.personal,
        zone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
        quiet: true,
      },
  );
  if (!viewer) return null;
  const actor = { workspace: viewer.workspace.id, person: viewer.person.id };
  const change = async (enable: boolean) => {
    if (!online || busy) return;
    report("");
    status("");
    setBusy(true);
    let added: PushSubscription | undefined;
    try {
      if (!enable) {
        update(await client.filePush({ action: "disable", actor }));
        status("Alerts are off for this sign-in.");
        // The registration belongs solely to Files notifications. The current
        // session is already unsubscribed server-side even when offline later.
        if (supported()) {
          const reg = await navigator.serviceWorker.getRegistration(scope).catch(() => undefined);
          if (reg?.scope === new URL(scope, location.origin).href)
            await reg.pushManager
              .getSubscription()
              .then((s) => s?.unsubscribe())
              .catch(() => undefined);
        }
        return;
      }
      if (!device.publicKey || !supported()) throw new Error("unavailable");
      const permission = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
      if (permission !== "granted") {
        report("Notifications are off. Allow them for Admetos in your browser settings to use device alerts.");
        return;
      }
      const reg = await navigator.serviceWorker.register(scope + "alerts.js", { scope, updateViaCache: "none" });
      await activated(reg);
      const key = Uint8Array.from(atob(device.publicKey.replace(/-/g, "+").replace(/_/g, "/")), (ch) => ch.charCodeAt(0));
      const existing = await reg.pushManager.getSubscription();
      const sub = existing ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }));
      if (!existing) added = sub;
      const { endpoint, keys } = sub.toJSON();
      if (!endpoint || !keys?.auth || !keys.p256dh) throw new Error("unavailable");
      const next = await client.filePush({
        action: "enable",
        actor,
        settings,
        subscription: { endpoint, expirationTime: sub.expirationTime, keys: { auth: keys.auth, p256dh: keys.p256dh } },
      });
      if (!next.settings) throw new Error("unavailable");
      update(next);
      status("Device alerts saved for this sign-in.");
    } catch {
      if (added) await added.unsubscribe().catch(() => undefined);
      report("Couldn’t register this device. Check your browser support, connection and notification permission.");
    } finally {
      setBusy(false);
    }
  };
  const check = (k: keyof Omit<FilePushTopics, "zone">, label: string) => (
    <label>
      <input type="checkbox" checked={settings[k]} onChange={(e) => save({ ...settings, [k]: e.target.checked })} />
      {label}
    </label>
  );
  const available = device.available && supported();
  return (
    <div>
      <p>
        Choose what can interrupt you on this device, even with Admetos closed. The lock screen shows only “You have new activity in Files.”
        Signing out ends alerts.
      </p>
      {available ? (
        <fieldset disabled={busy}>
          {check("mentions", "Mentions in file comments")}
          {check("requests", "Requests for access")}
          {!viewer.workspace.personal && check("deadlines", "Approvals and document requests due within 24 hours")}
          {check("quiet", "Mute from 22:00 to 08:00 (" + settings.zone + ")")}
          <p>Checks every 15 minutes. At most one alert an hour and eight per day. These settings save separately from your digest.</p>
        </fieldset>
      ) : (
        <p>Use a supported browser over HTTPS. On iPhone or iPad, add Admetos to your Home Screen and open it there.</p>
      )}
      {device.settings && device.until && <p>Enabled until {new Date(device.until).toLocaleDateString()} or sign-out, whichever comes first.</p>}
      <div className="flex flex-wrap gap-2">
        {device.settings && (
          <Button size="sm" disabled={!online || busy} onClick={() => void change(false)}>
            Turn off alerts
          </Button>
        )}
        {available && (
          <Button
            size="sm"
            disabled={!online || busy || (!settings.requests && !settings.mentions && !settings.deadlines)}
            onClick={() => void change(true)}
          >
            {device.settings ? "Update device alerts" : "Turn on device alerts"}
          </Button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {done && <p role="status">{done}</p>}
    </div>
  );
}
