import { Grid2x2 as JigGrid2x2 } from "@orbit/core/icons";
import { IconAction, InlineAction } from "../../components/actions";
import { RadioGroup, RadioGroupItem } from "../../../.apollo/build/controls";
import { useEffect, useState, useMemo } from "react";
import {matchesPicker,validatePickerRules} from "@admetos/sdk/files";
import type {PickConstraints, FileRecipient, FilesPickerAnswer, PickedFile, FileReference} from "@admetos/contracts";
import type { DriveItem } from "../../client/types";
import { ClientError } from "../../client/port";
import { Button, Modal, Select } from "../../components/ui";
import { useClient, useResource } from "../../lib/data";
import { stamp } from "../../lib/format";
import { displayBytes } from "./formats";
import { FileArt, FolderArt } from "../../components/file-art";

type Intent = { handoff?:true; target: FileRecipient; request: string; rules?: PickConstraints; multiple?: true; suggest?: string[] };
type Choice = { item: DriveItem; tracking: "latest" | "keep"; action: "read" | "edit"; days: number };
export type Choose = (file: DriveItem, ...rest: DriveItem[]) => void;
/** Never use an unverified URL as a postMessage destination, even on cancel. */
export function pickerIntent(query: URLSearchParams, workspace: string): Intent | null {
  const mode = query.get("pick"),
    app = query.get("app") ?? "",
    origin = query.get("origin") ?? "",
    request = query.get("request") ?? "";
  if (
    (mode !== "reference" && mode !== "copy" && mode !== "grant" && mode !== "folder") ||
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
  const result: Intent = { target: { app, origin, workspace, mode }, request };
  if(query.has("handoff")){
    if(query.get("handoff")!=="candor-evidence" || app!=="candor" || mode!=="copy" || !/^[0-9a-f-]{36}$/.test(request) || query.has("multiple"))return null;
    result.handoff=true;
  }
  const raw = query.get("rules");
  if (raw) {
    if (raw.length > 4096) return null;
    try {
      result.rules = validatePickerRules(JSON.parse(raw));
    } catch {
      return null;
    }
  }
  if ((mode === "grant" || mode === "folder") && !result.rules) return null;
  if (query.has("multiple")) {
    if (query.get("multiple") !== "1" || mode === "folder" || !result.rules?.maxFiles) return null;
    result.multiple = true;
  }
  if (query.has("suggest")) {
    const ids = query.get("suggest")!.split(",");
    if (ids.length > (result.rules?.maxFiles ?? 1) || mode === "folder" || ids.some((id) => !/^fil_[a-zA-Z0-9]{16,40}$/.test(id))) return null;
    result.suggest = [...new Set(ids)];
  }
  return result;
}
const matches = (a: FileRecipient, b: FileRecipient) =>
  a.app === b.app && a.workspace === b.workspace && a.mode === b.mode && a.origin === b.origin;
const total = (items: Choice[]) => items.reduce((n, c) => n + (c.item.sizeBytes ?? 0), 0);
const asChoice = (item: DriveItem): Choice => ({ item, tracking: item.readOnly ? "latest" : "keep", action: "read", days: 7 });

export type PickerPlan = (items: DriveItem[]) => { additions: DriveItem[]; warning: string };

/** Preview the very same subset the confirmation will show, including choices
 * already made in other folders. The server repeats all policy and size checks. */
export function planSelection(
  items: DriveItem[],
  prior: DriveItem[],
  mode: FileRecipient["mode"],
  rules: PickConstraints,
  max: number,
): ReturnType<PickerPlan> {
  const additions: DriveItem[] = [];
  const chosen = new Set(prior.map((item) => item.id));
  let bytes = prior.reduce((n, item) => n + (item.sizeBytes ?? 0), 0);
  const folder = mode === "folder";
  let warning = "";
  for (const item of items) {
    if (chosen.has(item.id)) continue;
    const size = item.sizeBytes ?? 0;
    if (item.trashedAt) warning = "Restore this item first.";
    else if (folder && item.kind !== "folder") warning = "Select a folder.";
    else if (folder && item.limited) warning = "This folder has limited access.";
    else if (folder && item.app !== "drive") warning = "Choose a folder outside App files.";
    else if (!folder && (item.kind === "folder" || !item.versionId)) warning = "Select individual files.";
    else if (!folder && !matchesPicker({ name: item.name, bytes: size, mediaType: item.mediaType ?? "" }, rules))
      warning = "Some items don’t match the requested types or size limit.";
    else if ((rules.writable || mode === "grant") && item.readOnly) warning = "Choose an item you can edit.";
    else if (chosen.size >= max) warning = "Choose up to " + max + (max === 1 ? " item." : " items.");
    else if (bytes + size > (rules.maxTotalBytes ?? Infinity)) warning = "These files exceed the combined limit.";
    else {
      chosen.add(item.id);
      additions.push(item);
      bytes += size;
    }
  }
  if (!warning && !additions.length && items.length) warning = "Already included. Review your choices above.";
  return { additions, warning };
}

export function useFilePicker(query: URLSearchParams, workspace: string) {
  const client = useClient(),
    intent = useMemo(() => pickerIntent(query, workspace), [query, workspace]);
  const [verified, setVerified] = useState<{ key: string; answer: FilesPickerAnswer | null }>();
  const [choices, select] = useState<Choice[]>([]);
  const [show, review] = useState(false);
  const [busy, wait] = useState(false);
  const [error, report] = useState("");
  const [done, finish] = useState<"sent" | "canceled">();
  const [result, delivered] = useState<FilesPickerAnswer>();
  const key = JSON.stringify(intent);
  const [scopeKey, setScopeKey] = useState(key);
  if (scopeKey !== key) {
    setScopeKey(key);
    select([]);
    review(false);
    finish(undefined);
    report("");
    delivered(undefined);
  }
  const [opener] = useState(() => window.opener && !window.opener.closed);
  const detached = !intent || (!intent.handoff && !opener);
  useEffect(() => {
    if (!intent || detached) return;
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
  }, [key, client, intent, detached]);
  const target = !detached && verified?.key === key ? verified.answer : null;
  const rules = intent?.rules ?? {},
    multi = !!intent?.multiple,
    folder = target?.mode === "folder",
    grant = target?.mode === "grant",
    copy = target?.mode === "copy";
  const max = multi ? (rules.maxFiles ?? 1) : 1;
  const plan: PickerPlan | undefined =
    target && !done && !result
      ? (items) => planSelection(items, multi ? choices.map((c) => c.item) : [], target.mode, rules, max)
      : undefined;
  const add: Choose | undefined = !plan
    ? undefined
    : (first, ...rest) => {
        const { additions, warning } = plan([first, ...rest]);
        const selected = [...(multi ? choices : []), ...additions.map(asChoice)];
        report(warning);
        if (selected.length) {
          select(selected);
          review(true);
        }
      };
  const suggested = async () => {
    if (!intent?.suggest || !add || busy) return;
    wait(true);
    try {
      const answers = await Promise.allSettled(intent.suggest.map((id) => client.driveFile(id)));
      const items = answers.flatMap((r) => (r.status === "fulfilled" && !r.value.external ? [r.value.item] : []));
      if (items[0]) add(items[0], ...items.slice(1));
      if (items.length !== answers.length) report("Some suggested files are unavailable.");
    } finally {
      wait(false);
    }
  };
  const change = (i: number, value: Partial<Omit<Choice, "item">>) =>
    select((items) => items.map((choice, j) => (i === j ? { ...choice, ...value } : choice)));
  const back = (answer?: FilesPickerAnswer) => {
    if (!target || !intent || (answer && !matches(target, answer))) return;
    if(intent.handoff){
      const next=new URL("/app/evidence/from-files",target.origin);
      next.search=new URLSearchParams({state:intent.request,...(answer?.file?{id:answer.file.id,version:answer.file.versionId}:{cancel:"1"})}).toString();
      finish(answer ? "sent" : "canceled");
      window.location.replace(next.href);
      return;
    }
    if (window.opener && !window.opener.closed) {
      const selected = answer?.file;
      const file = selected ? { ...selected, workspace } : null;
      window.opener.postMessage(
        {
          type: "admetos.files.selection",
          request: intent.request,
          workspace,
          app: target.app,
          mode: target.mode,
          ...(answer
            ? folder
              ? { folder: answer.folder }
              : multi
                ? { files: answer.files, failed: answer.failed ?? [] }
                : { file }
            : { file: null, canceled: true }),
        },
        target.origin,
      );
    }
    // postMessage queues a task. Closing the sender here can clear its
    // WindowProxy before WebKit delivers the event. The requesting SDK
    // closes the picker only after verifying the response and its source.
    finish(answer ? "sent" : "canceled");
    select([]);
    review(false);
  };
  const send = async () => {
    const first = choices[0];
    if (!intent || !target || !first || busy) return;
    if (!intent.handoff&&(!window.opener || window.opener.closed)) {
      report("The requesting window closed. Choose again from the connected app.");
      return;
    }
    if (result) {
      back(result);
      return;
    }
    wait(true);
    report("");
    try {
      const picked = choices.map(({ item, tracking, action, days }): PickedFile => ({
        id: item.id,
        versionId: item.versionId!,
        ...(!copy ? { tracking } : {}),
        ...(grant ? { action, days } : {}),
      }));
      const answer = await client.drivePicker({
        ...intent.target,
        ...(intent.rules ? { rules } : {}),
        ...(folder ? { folder: first.item.id } : multi ? { files: picked } : { file: picked[0]! }),
      });
      if (!matches(answer, target) || !(folder ? answer.folder : multi ? answer.files : answer.file)) throw new Error("Recipient changed");
      if (answer.failed?.length) {
        if (answer.files?.length) delivered(answer);
        report(
          answer.files?.length
            ? "Only some items were accepted. Return the successful selections to the app."
            : "These files could not be sent. Reopen the current versions and check access.",
        );
        return;
      }
      back(answer);
    } catch (e) {
      report(
        e instanceof ClientError && e.code === "conflict"
          ? "This version changed. Reopen the file and try again."
          : e instanceof ClientError && e.code === "forbidden"
            ? "The app or your account doesn’t have permission. Try a reference or contact a manager."
            : "Unable to send the selection. Check your workspace and app permissions.",
      );
    } finally {
      wait(false);
    }
  };
  const prompt = folder ? "Choose a folder" : multi ? "Choose files" : "Choose a file";
  const banner =
    !query.has("pick") ? null : done ? (
      <div role="status" className="files-pick">
        <div>
          <strong>{done === "sent" ? "Selection submitted" : "Selection canceled"}</strong>
          <span>Return to the app to continue.</span>
        </div>
        <Button size="sm" onClick={() => window.close()}>Close</Button>
      </div>
    ) : (
      <div role="status" className="files-pick">
        {target ? (
          <>
            <div>
              <strong>
                {prompt} for {target.name}
              </strong>
              <span>
                {target.origin} ·{" "}
                {copy
                  ? "Send a separate copy"
                  : grant
                    ? "Grant access to the original"
                    : folder
                      ? "Return a folder reference"
                      : "Use an existing file"}
              </span>
              {(rules.accept || rules.maxBytes !== undefined || rules.maxTotalBytes !== undefined || multi) && (
                <span>
                  {[
                    rules.accept?.join(", "),
                    multi ? "Up to " + max + " files" : "",
                    rules.maxBytes !== undefined ? displayBytes(rules.maxBytes) + " each" : "",
                    rules.maxTotalBytes !== undefined ? displayBytes(rules.maxTotalBytes) + " total" : "",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              )}
              {!show && error && <strong role="alert">{error}</strong>}
            </div>
            {intent?.suggest && (
              <Button size="sm" disabled={busy} onClick={() => void suggested()}>
                Review suggestions
              </Button>
            )}
            {!!choices.length && (
              <Button size="sm" variant="primary" onClick={() => review(true)}>
                Review {choices.length}
              </Button>
            )}
            <Button size="sm" onClick={() => back()}>
              Cancel
            </Button>
          </>
        ) : detached || verified?.key === key ? (
          "This app couldn’t be verified in the current workspace. Open the picker again from a connected app."
        ) : (
          "Checking the connected app…"
        )}
      </div>
    );
  const title = folder
    ? "Use this folder"
    : multi
      ? "Send " + choices.length + " files"
      : copy
        ? "Send a copy"
        : grant
          ? "Allow file access"
          : "Use this file";
  const confirm =
    target && show && choices.length ? (
      <Modal
        open
        title={grant ? "Allow " + target.name + " to access " + (multi ? choices.length + " files?" : "this file?") : title + (copy || multi ? " to " : " in ") + target.name + "?"}
        onClose={() => {
          if (!busy && !result) review(false);
        }}
        footer={
          <>
            {!result && (
              <Button
                disabled={busy}
                onClick={() => {
                  review(false);
                  report("");
                  if (!multi) select([]);
                }}
              >
                {multi ? "Choose more" : "Cancel"}
              </Button>
            )}
            <Button loading={busy} variant="primary" onClick={() => void send()}>
              {result
                ? "Return " + result.files?.length + " items"
                : folder
                  ? "Use folder"
                  : grant
                    ? "Allow access"
                    : copy
                      ? multi
                        ? "Send copies"
                        : "Send copy"
                      : multi
                        ? "Use files"
                        : "Use file"}
            </Button>
          </>
        }
      >
        <div className="files-form-stack files-picker-review">
          <p>
            <strong>{target.name}</strong> · {target.origin}
          </p>
          <p>
            {copy
              ? "The app and workspace administrators get an independent attachment. Changes to the original won’t sync. Removing the installation leaves this copy in App files."
              : grant
                ? "The app can read the files you choose until access expires. It can keep its own fields on the connection. You can also allow it to save changes. Revoke access in Files settings."
                : folder
                  ? "The app receives the folder name and a reference. This does not grant access to the folder or its contents."
                  : "The app receives file details and a reference. Opening it still requires access. Deleting the file or losing access can break this attachment."}
          </p>
          {multi && (
            <b>
              {choices.length} selected · {displayBytes(total(choices))}
            </b>
          )}
          {choices.map(({ item, tracking, action, days }, i) => (
            <section key={item.id}>
              <div className="files-picker-line">
                {folder ? <FolderArt /> : <FileArt name={item.name} size={32} />}
                <b dir="auto">{item.name}</b>
                {!folder && <span>{displayBytes(item.sizeBytes ?? 0)}</span>}
                {multi && !result && (
                  <IconAction
                    className="files-glyph"
                    aria-label={"Remove " + item.name}
                    onClick={() => {
                      select(choices.filter((c) => c.item.id !== item.id));
                      if (choices.length === 1) review(false);
                    }}
                    disabled={busy}
                  >
                    ×
                  </IconAction>
                )}
              </div>
              {result ? (
                <small>{result.failed?.some((f) => f.id === item.id) ? "Couldn’t send" : "Ready"}</small>
              ) : (
                !copy &&
                !folder && (
                  <>
                    <fieldset className="files-choice" disabled={busy}>
                      <legend>When the original changes</legend>
                      <RadioGroup aria-label="When the original changes" disabled={busy} name={"reference" + i} value={tracking}
                        onValueChange={v => change(i, { tracking: v as "latest" | "keep" })}>
                      <label>
                        <RadioGroupItem value="latest" />{" "}
                        Follow latest
                      </label>
                      <label>
                        <RadioGroupItem value="keep" disabled={item.readOnly || action === "edit"} />{" "}
                        Keep this version
                      </label>
                      </RadioGroup>
                      {item.readOnly ? (
                        <small>Only editors can keep versions.</small>
                      ) : (
                        tracking === "keep" && (
                          <small>This version stays in workspace storage until released in Details or the file is permanently deleted.</small>
                        )
                      )}
                    </fieldset>
                    {grant && (
                      <div className="files-picker-line">
                        <label>
                          Access
                          <Select
                            value={action}
                            disabled={busy}
                            onValueChange={(nextValue) => change(i, nextValue === "edit" ? { action: "edit", tracking: "latest" } : { action: "read" })}
                          >
                            <option value="read">Read only</option>
                            <option value="edit">Read and save changes</option>
                          </Select>
                        </label>
                        <label>
                          Expires
                          <Select
                            value={days}
                            disabled={busy}
                            onValueChange={(nextValue) => change(i, { days: Number(nextValue) })}
                          >
                            {[1, 7, 30, 90].map((n) => (
                              <option key={n} value={n}>
                                {n === 1 ? "1 day" : n + " days"}
                              </option>
                            ))}
                          </Select>
                        </label>
                      </div>
                    )}
                  </>
                )
              )}
            </section>
          ))}
          {error && (
            <p role="alert" className="files-warning">
              {error}
            </p>
          )}
        </div>
      </Modal>
    ) : null;
  return { banner, confirm, plan, choose: folder ? undefined : add, chooseFolder: folder ? add : undefined, multi };
}

function OwnerFields({grant}:{grant:string}){
  const data=useResource("files:app-details:"+grant,c=>c.files({op:"appDetails",grant}),"fresh");
  if(data.error)return <p role="alert">Details unavailable. Check that the app is still connected.</p>;
  if(!data.data)return <p role="status">Checking app details…</p>;
  const {fields,previousVersion}=data.data;
  if(!fields.length)return <p>The app hasn’t shared any fields with you.</p>;
  return <div className="files-form-stack">
    <p>From the app · Visible to you for this connection only.{previousVersion?" These values refer to an earlier version.":""}</p>
    <dl className="break-words">{fields.map(f=><div key={f.key}><dt className="font-medium">{f.key}</dt><dd dir="auto">{f.value}</dd></div>)}</dl>
  </div>;
}
function AppFields({grant}:{grant:string}){
  const [show,expand]=useState(false);
  return <div><InlineAction type="button" aria-expanded={show} className="files-link" onClick={()=>expand(!show)}>
    {show?"Hide app details":"View app details"}
  </InlineAction>{show&&<OwnerFields grant={grant}/>}</div>;
}

export function ConnectedApps({ close, file, refresh }: { close?: () => void; file?: string; refresh: () => void }) {
  const client = useClient();
  const list = useResource("files:connected:" + (file ?? "all"), (c) => c.files({ op: "apps", ...(file ? { file } : {}) }), "fresh");
  const [selected, prompt] = useState<FileReference>(),
    [error, report] = useState(""),
    [busy, wait] = useState(false);
  const revoke = async () => {
    if (!selected?.grant || busy) return;
    wait(true);
    report("");
    try {
      await client.files({ op: "disconnect", id: selected.grant.id });
      list.reload();
      prompt(undefined);
      refresh();
    } catch {
      report("Couldn’t revoke access. Refresh and try again.");
    } finally {
      wait(false);
    }
  };
  if (file && !list.data?.length && !list.error) return null;
  const contents = (
    <div className="files-form-stack files-picker-review">
      {file ? <b>Connected apps</b> : <p>Apps with direct access to originals you selected. Independent attachments are in App files.</p>}
      {list.error ? (
        <p role="alert">
          Couldn’t check permissions.{" "}
          <InlineAction className="files-link" onClick={list.reload}>
            Retry
          </InlineAction>
        </p>
      ) : list.data ? (
        list.data.length ? (
          list.data.map((g) => (
            <section key={g.grant.id}>
              <div className="files-picker-line">
                <JigGrid2x2 aria-hidden size={18} />
                <b>{g.name}</b> <span>{g.origin}</span>
              </div>
              <strong dir="auto">{g.file.name}</strong>
              <p>
                {g.viewerAction?g.viewerAction+" · ":""}{g.grant.action === "edit" ? "Read and save" : "Read only"} · {g.file.tracking === "keep" ? "Fixed revision" : "Latest version"}{" "}
                · Until {stamp(g.grant.expiresAt)}
              </p>
              {!file&&<AppFields grant={g.grant.id}/>}
              {selected?.grant?.id === g.grant.id ? (
                <>
                  <p>Future reads and saves will stop. App fields for this connection will be removed. The app may already have downloaded a copy.</p>
                  <div className="files-form-footer">
                    <Button size="sm" disabled={busy} onClick={() => prompt(undefined)}>
                      Cancel
                    </Button>
                    <Button size="sm" loading={busy} onClick={() => void revoke()}>
                      Revoke access
                    </Button>
                  </div>
                </>
              ) : (
                <Button size="sm" onClick={() => prompt(g.file)}>
                  Stop access
                </Button>
              )}
            </section>
          ))
        ) : (
          <p>No active file permissions.</p>
        )
      ) : (
        <p role="status">Checking permissions…</p>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
  return close ? (
    <Modal open title="Connected apps" onClose={close} footer={<Button onClick={close}>Done</Button>}>
      {contents}
    </Modal>
  ) : (
    contents
  );
}
