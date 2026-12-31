import {
  PickerSelection,
  matchesPicker,
  type PickedFile,
  type DriveFile,
  type FileReference,
  type GrantedFile,
} from "@admetos/contracts";
import type { MemberRoute, Recipient } from "./scope";
import { STATUS, answer, json, type Input } from "./wire";

/** The installed recipient and its current origin are resolved before
 * the picker can pin a version, create a copy or issue a grant. */
export async function pick(
  { drive, c }: MemberRoute<"attach" | "command" | "get" | "getFolder" | "versionAction">,
  b: Input,
  recipient: Recipient,
): Promise<Response> {
  const { workspace, app, origin, mode } = b;
  if (
    workspace !== c.orgId ||
    typeof app !== "string" ||
    !/^[a-z][a-z0-9-]{1,39}$/.test(app) ||
    (mode !== "reference" && mode !== "copy" && mode !== "folder" && mode !== "grant") ||
    typeof origin !== "string" ||
    origin.length > 512 ||
    !URL.canParse(origin) ||
    new URL(origin).protocol !== "https:" ||
    new URL(origin).origin !== origin
  )
    return json({ error: "forbidden" }, 403);
  const verified = await recipient({ workspace, app, origin, mode });
  if (
    !verified ||
    verified.app !== app ||
    verified.origin !== origin ||
    verified.workspace !== c.orgId ||
    verified.mode !== mode ||
    typeof verified.name !== "string"
  )
    return json({ error: "forbidden" }, 403);
  const target = { workspace, app, origin, mode, name: verified.name };
  const selection = PickerSelection.safeParse({ rules: b.rules, folder: b.folder, file: b.file, files: b.files });
  if (!selection.success) return json({ error: "invalid" }, 400);
  const { folder, file, files, rules = {} } = selection.data;
  const inputs = [folder, file, files].filter((x) => x !== undefined);
  if (!inputs.length) return json(target);
  if (inputs.length !== 1 || !!folder !== (mode === "folder")) return json({ error: "invalid" }, 400);
  if (folder) {
    const r = await drive.getFolder(c, folder, "picker");
    if (!r.ok) return answer(r, () => null);
    const f = r.value;
    if (
      f.pickerAllowed !== true ||
      f.id !== folder ||
      f.trashedAt ||
      f.limited ||
      f.orgId !== c.orgId ||
      f.space.kind === "app" ||
      (rules.writable && !f.writable)
    )
      return json({ error: "forbidden" }, 403);
    return json({ ...target, folder: { id: f.id, urn: f.urn, name: f.name, workspace: c.orgId, writable: !!f.writable } });
  }
  const selected = files ?? [file!];
  if (
    selected.length > (rules.maxFiles ?? 1) ||
    new Set(selected.map((f) => f.id)).size !== selected.length ||
    selected.some(
      (f) =>
        (mode === "copy" && f.tracking) ||
        (mode !== "grant" && (f.days !== undefined || f.action !== undefined)) ||
        (mode === "grant" && (!f.days || !f.action || !f.tracking || (f.action === "edit" && f.tracking !== "latest"))),
    )
  )
    return json({ error: "invalid" }, 400);
  const ready: { choice: PickedFile; value: DriveFile }[] = [];
  const failures: { id: string; error: string }[] = [];
  const reject = (id: string, error: string) => {
    failures.push({ id, error });
    const [status, label] = STATUS[error] ?? [503, "unavailable"];
    return json({ error: label }, status);
  };
  let total = 0;
  // Resolve every source before any copies, version pins or grants.
  for (const choice of selected) {
    const r = await drive.get(c, choice.id, "picker");
    if (!r.ok) {
      const denied = reject(choice.id, r.code);
      if (!files) return denied;
      continue;
    }
    const f = r.value;
    // A previous deployment may not yet understand a picker-purpose read.
    // Never return a reference or mutate a pin without a positive decision.
    if (f.pickerAllowed !== true || f.delivery?.denied.includes("apps")) {
      const denied = reject(choice.id, "forbidden");
      if (!files) return denied;
      continue;
    }
    if (
      f.external ||
      f.orgId !== c.orgId ||
      f.trashedAt ||
      f.scan !== "clean" ||
      f.versionId !== choice.versionId ||
      f.id !== choice.id
    ) {
      const denied = reject(choice.id, "conflict");
      if (!files) return denied;
      continue;
    }
    if (!matchesPicker(f, rules) || (rules.writable && !f.writable)) {
      const denied = reject(choice.id, "invalid");
      if (!files) return denied;
      continue;
    }
    total += f.bytes;
    ready.push({ choice, value: f });
  }
  if (total > (rules.maxTotalBytes ?? Infinity)) return json({ error: "too_large" }, 413);
  const accepted: FileReference[] = [];
  for (const { choice, value } of ready) {
    let f = value;
    if (mode === "grant") {
      const r = await drive.command(
        c,
        { op: "connect", id: f.id, version: f.versionId, tracking: choice.tracking!, days: choice.days!, action: choice.action! },
        { app: { id: app, origin } },
      );
      if (!r.ok) {
        const denied = reject(choice.id, r.code);
        if (!files) return denied;
        continue;
      }
      accepted.push((r.value as GrantedFile).file);
      continue;
    }
    if (mode === "copy") {
      const r = await drive.attach(c, f.id, f.versionId, app);
      if (!r.ok) {
        const denied = reject(choice.id, r.code);
        if (!files) return denied;
        continue;
      }
      f = r.value;
      if (f.orgId !== c.orgId || f.trashedAt || f.scan !== "clean") return json({ error: "conflict" }, 409);
    } else if (choice.tracking !== "latest") {
      const kept = await drive.versionAction(c, f.id, f.versionId, "keep", app);
      if (!kept.ok) {
        const denied = reject(choice.id, kept.code);
        if (!files) return denied;
        continue;
      }
    }
    accepted.push({
      ...(choice.tracking ? { tracking: choice.tracking } : {}),
      ...(b.rules || files ? { workspace: c.orgId } : {}),
      id: f.id,
      urn: f.urn,
      versionId: f.versionId,
      name: f.name,
      mediaType: f.mediaType,
      bytes: f.bytes,
    });
  }
  return json({ ...target, ...(files ? { files: accepted, failed: failures } : { file: accepted[0] }) });
}
