import { digest, MAX_SET, verifyGuideSet } from "../private-guides.mjs";

// File bytes stay in this closure. Never display submitted text or a file
// name. Only the bounded, verified app IDs can reach the status line.
export function localGuideControls({ byId, fill, settings, refresh }) {
  const input = byId("private-input");
  const pin = byId("private-pin");
  const pick = byId("private-pick");
  const check = byId("private-check");
  const clear = byId("private-clear");
  const status = byId("private-status");
  let file, accepted;
  let serial = 0, checking = false, selected = false;
  let message = "";

  function reset(reason = "") {
    serial++;
    accepted = undefined;
    selected = true;
    checking = false;
    message = reason;
    delete status.dataset.result;
  }

  function discard(leaving = false) {
    reset("The private selection was cleared. Recheck the file or remove the selection.");
    file = undefined;
    pin.value = input.value = "";
    selected = leaving;
  }

  function remove(leaving) {
    discard(leaving);
    refresh();
  }

  function sync(busy, address) {
    // Also cover form restoration that bypasses the input listener.
    if (accepted && (accepted.url !== address?.url || accepted.issuer !== address?.issuer ||
        accepted.input.expected !== pin.value)) reset();
    if (pin.value && !selected) reset();
    pick.disabled = busy;
    clear.disabled = busy || !selected;
    const small = file && file.size > 0 && file.size <= MAX_SET;
    check.disabled = !!(busy || checking || accepted || !address || !small || !digest(pin.value));
    fill("private-file", file ? file.size.toLocaleString("en") + " bytes selected" : "");
    fill("private-pick", file ? "Replace guide set" : "Choose guide set");
    fill("private-total", accepted ? "· " + accepted.apps.length + " included" : selected ? "· Check required" : "· Optional");
    fill("private-status", !selected ? "Files stay on this device. Instructions grant no permissions." :
      accepted ? "Fingerprint and destination match. Included apps are " + accepted.apps.join(", ") + "." :
      checking ? "Checking the guide set on this device…" : message ||
      (!address ? "Enter the workspace slug for this guide set." : file && !small ? "Choose a nonempty file up to 512 KiB." :
        !file ? "Choose a guide set or remove private guides." :
          !digest(pin.value) ? "Enter sha256: followed by 64 lowercase hexadecimal digits." :
            "Check the file or remove the selection to enable ZIPs."));
    return selected && !accepted;
  }

  pick.addEventListener("click", () => input.click());
  input.addEventListener("change", () => {
    const next = input.files?.[0];
    input.value = "";
    if (!next) return;
    reset();
    file = next;
    refresh();
  });
  pin.addEventListener("input", () => reset());
  byId("workspace").addEventListener("input", () => { if (selected) reset(); });
  for (const node of document.querySelectorAll('input[name="surface"]')) {
    node.addEventListener("input", () => { if (selected) reset(); });
  }
  clear.addEventListener("click", () => {
    remove(false);
    pick.focus();
  });
  window.addEventListener("pagehide", () => { if (selected) remove(true); });
  check.addEventListener("click", async () => {
    if (check.disabled || !file || file.size > MAX_SET) return;
    const request = ++serial;
    const options = settings(), expected = pin.value, source = file;
    checking = true;
    delete status.dataset.result;
    refresh();
    try {
      const bytes = new Uint8Array(await source.arrayBuffer());
      if (bytes.byteLength !== source.size) throw Error();
      const input = { bytes, expected };
      const result = await verifyGuideSet(options, input);
      if (request !== serial) return;
      const { url, issuer } = result.address;
      accepted = { input, url, issuer, apps: result.files.map(item => item.record.app) };
      status.dataset.result = "matched";
    } catch {
      if (request !== serial) return;
      status.dataset.result = "failed";
      message = "Cannot include this set. Check the file, fingerprint, workspace, server, issuer and tool list.";
    } finally {
      if (request === serial) {
        checking = false;
        refresh();
      }
    }
  });

  return { discard, sync, current: () => accepted?.input };
}
