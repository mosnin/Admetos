import { FileText as JigFileText, Lock as JigLock, X as JigX } from "@orbit/core/icons";
import { InlineAction, RowAction } from "../../components/actions";
import { filesRoot } from "../../lib/dashboard";
import { useEffect, useRef, useState, useMemo } from "react";
import { useSearchParams } from "react-router";
import type { FileProductInput, FileProductSource, ProductRecipient, ProductReplies, FileReference } from "@admetos/contracts";
import { Button, Modal, Select, Input } from "../../components/ui";
import { PageHead } from "../../components/data";
import { useShell } from "../../shell";
import type { DrivePlace, DriveUsageView } from "../../client/types";
import { useClient, useResource } from "../../lib/data";
import { uploadFile } from "../../lib/upload";
import { isValidName, displayBytes } from "./formats";
import { fileDigests } from "./import-reader";
import { incrementalCost, dollars } from "./pricing";
import { SaveToFiles } from "./embedded";
import "./products.css";

type Info = ProductReplies["productInfo"];
type Offer = { file: File; material?: FileProductInput } | { id: string; recipients: ProductRecipient[] };
type WindowTask = {
  info: Info;
  source: FileProductSource;
  complete: (status: "granted" | "unchanged" | "canceled" | "saved", file?: FileReference) => void;
};
const invalid = "This app request is unavailable. Check the workspace and start again in the app.";
const lost = "The app window closed. Start again in the app.";
const roleNames = { none: "No access", viewer: "Viewer", commenter: "Commenter", editor: "Editor" };
const accessNames = {
  person: "Personal grant",
  team: "Team grant",
  workspace: "Workspace grant",
  link: "Link",
  guest: "Guest",
  memory: "Shared memory",
  agent: "Agent",
  shareLock: "Manager sharing control",
};

export function parseSource(query: URLSearchParams, actor: FileProductSource["actor"]): FileProductSource | null {
  const app = query.get("app") ?? "",
    origin = query.get("origin") ?? "",
    action = query.get("action") ?? "",
    kind = query.get("product"),
    request = query.get("request") ?? "";
  const slug = /^[a-z][a-z0-9-]{1,39}$/;
  if (
    !actor.workspace ||
    !actor.person ||
    query.get("workspace") !== actor.workspace ||
    !slug.test(app) ||
    !URL.canParse(origin) ||
    origin.length > 255 ||
    new URL(origin).protocol !== "https:" ||
    new URL(origin).origin !== origin ||
    !/^([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/i.test(request) ||
    (kind !== "create" && kind !== "share") ||
    (kind === "create" ? !slug.test(action) : !!action) ||
    query.has("pick")
  )
    return null;
  return { origin, app, actor, request, intent: kind === "create" ? { kind, action } : { kind } };
}

export function readOffer(source: FileProductSource, info: Info, data: Record<string, unknown>): Offer | null {
  if (source.actor.person !== data.person) return null;
  if (source.intent.kind === "create") {
    const f = data.file,
      c = info.creator;
    if (
      !(f instanceof File) ||
      !c ||
      !isValidName(f.name) ||
      f.name !== f.name.trim() ||
      /[\u202a-\u202e\u2066-\u2069]/.test(f.name) ||
      f.size > c.maxBytes ||
      !c.extensions.some((ext) => f.name.toLowerCase().endsWith(ext) && f.name.length > ext.length) ||
      f.type.split(";")[0] !== c.type
    )
      return null;
    const m = data.material as Partial<FileProductInput> | undefined;
    if (m === undefined) return c.start ? null : { file: f };
    if (!m || typeof m !== "object") return null;
    if (
      m.kind === "template" &&
      c.start &&
      typeof m.ticket === "string" &&
      /^tpl_[a-zA-Z0-9]{24}$/.test(m.ticket) &&
      (c.start.kind === "form" ? typeof m.responseId === "string" && /^[a-zA-Z0-9_-]{1,96}$/.test(m.responseId) : m.responseId === undefined)
    )
      return { file: f, material: { kind: "template", ticket: m.ticket, ...(m.responseId ? { responseId: m.responseId } : {}) } };
    if (
      m.kind === "derivative" &&
      !c.start &&
      typeof m.grant === "string" &&
      /^fga_[a-z0-9]{32}$/.test(m.grant) &&
      typeof m.version === "string" &&
      /^ver_[a-zA-Z0-9]{16,40}$/.test(m.version)
    )
      return { file: f, material: { kind: "derivative", grant: m.grant, version: m.version } };
    return null;
  }
  if (typeof data.id !== "string" || !/^fil_[A-Za-z0-9]{16,40}$/.test(data.id) || !Array.isArray(data.recipients) || data.recipients.length > 8)
    return null;
  const recipients: ProductRecipient[] = [];
  for (const item of data.recipients) {
    if (
      !item ||
      typeof item.userId !== "string" ||
      !item.userId ||
      item.userId.length > 100 ||
      !["editor", "commenter", "viewer"].includes(item.role) ||
      item.userId === source.actor.person ||
      recipients.some((r) => r.userId === item.userId)
    )
      return null;
    recipients.push({ userId: item.userId, role: item.role });
  }
  return { id: data.id, recipients };
}

export default function ProductRequest() {
  const [query] = useSearchParams();
  const { viewer } = useShell(),
    client = useClient();
  const [source] = useState(() => parseSource(query, { person: viewer?.person.id ?? "", workspace: viewer?.workspace.id ?? "" }));
  const [verified, verify] = useState<{ info: Info; offer: Offer }>();
  const [opener] = useState<Window | null>(() => window.opener && !window.opener.closed ? window.opener : null);
  const [error, fail] = useState(!opener || !source ? invalid : ""),
    [done, finish] = useState("");
  const common = useMemo(() => source
    ? {
        app: source.app,
        request: source.request,
        workspace: source.actor.workspace,
        product: source.intent.kind,
        ...(source.intent.kind === "create" ? { action: source.intent.action } : {}),
      }
    : null, [source]);
  useEffect(() => {
    if (!source || !opener || !common) return;
    let active = true,
      ready: Info | undefined;
    function receive(e: MessageEvent) {
      if (
        !ready ||
        !source ||
        !common ||
        !active ||
        e.source !== opener ||
        e.origin !== source.origin ||
        e.data?.type !== "admetos.files.offer" ||
        Object.entries(common).some(([key, value]) => e.data[key] !== value)
      )
        return;
      window.removeEventListener("message", receive);
      clearTimeout(timer);
      const offer = readOffer(source, ready, e.data);
      if (!offer) {
        fail("Check the signed-in account, file type, size and recipients in the app, then start again.");
        return;
      }
      verify({ offer, info: ready });
    }
    window.addEventListener("message", receive);
    const timer = setTimeout(() => {
      active = false;
      fail(lost);
    }, 20000);
    client
      .files({ op: "productInfo", source })
      .then((info) => {
        if (!active) return;
        if (info.app !== source.app || info.origin !== source.origin || opener.closed) throw new Error();
        ready = info;
        opener.postMessage({ ...common, type: "admetos.files.ready" }, source.origin);
      })
      .catch(() => {
        if (active) {
          clearTimeout(timer);
          fail(invalid);
        }
      });
    return () => {
      active = false;
      clearTimeout(timer);
      window.removeEventListener("message", receive);
    };
  }, [client, source, opener, common]);

  const complete: WindowTask["complete"] = (status, file) => {
    if (!source || !common || !verified) return;
    if (!opener || opener.closed) {
      finish(status === "saved" ? "The file was saved." : "Check Files for the current access.");
      return;
    }
    opener.postMessage({ ...common, type: "admetos.files.result", status, ...(file ? { file } : {}) }, source.origin);
    finish(
      status === "saved"
        ? "Saved to Files"
        : status === "granted"
          ? "Sharing updated"
          : status === "canceled"
            ? "Request canceled"
            : "Access unchanged",
    );
  };
  return (
    <div className="panel-scroll files-panel">
      <PageHead title="Files" crumb="Files" sub={viewer?.workspace.name ?? "Files"} />
      <div className="files-access-blocked">
        <div className="files-form-stack">
          <h2>{error ? "Request unavailable" : done || verified?.info.name || "Opening Files…"}</h2>
          <p role="status">{error || (done ? "You can return to the app." : (verified?.info.origin ?? "Checking the app and workspace…"))}</p>
          {(error || done) && (
            <>
              <a className="files-link" href={filesRoot}>
                Open Files
              </a>
              <Button onClick={() => window.close()}>Close</Button>
            </>
          )}
        </div>
      </div>
      {source &&
        verified &&
        !error &&
        !done &&
        ("file" in verified.offer ? (
          <Creation source={source} info={verified.info} file={verified.offer.file} material={verified.offer.material} complete={complete} />
        ) : (
          <ShareRequest source={source} info={verified.info} offer={verified.offer} complete={complete} />
        ))}
    </div>
  );
}

function Origin({ info }: { info: Info }) {
  const { viewer } = useShell();
  return (
    <div className="product-from">
      <JigLock aria-hidden size={18} />
      <div>
        <strong>{info.name}</strong>
        <small>{info.origin}</small>
      </div>
      <span>
        {viewer?.person.email} · {viewer?.workspace.name}
      </span>
    </div>
  );
}
type CreationProps = WindowTask & { file: File; material: FileProductInput | undefined };
function Creation(props: CreationProps) {
  const { material, info, source } = props;
  const preset = useResource(
    "product:preset:" + source.request,
    (c) => (material ? c.files({ op: "productPreset", material, source, installation: info.installation }) : Promise.resolve(null)),
    "fresh",
  );
  if (material && !preset.data)
    return (
      <Modal
        title="Check file source"
        open
        onClose={() => props.complete("canceled")}
        footer={<Button onClick={() => props.complete("canceled")}>Cancel</Button>}
      >
        {preset.error ? (
          <p role="alert">This template or editor no longer has permission. Start again from Files.</p>
        ) : (
          <p role="status">Checking the connection and source…</p>
        )}
      </Modal>
    );
  const hint = preset.data?.suggested;
  const to: DrivePlace | undefined =
    hint && (hint.space === "private" || hint.space === "workspace" || /^team:tem_[a-zA-Z0-9]{16,40}$/.test(hint.space))
      ? { ...hint, space: hint.space as DrivePlace["space"] }
      : undefined;
  return <CreateRequest {...props} initial={to} />;
}
function CreateRequest({ source, info, file, complete, initial, material }: CreationProps & { initial: DrivePlace | undefined }) {
  const client = useClient();
  const [input, choose] = useState<{ name: string; to: DrivePlace } | undefined>(() => (initial ? { name: file.name, to: initial } : undefined));
  const [review, show] = useState<{ result: ProductReplies["productDestination"]; usage: DriveUsageView }>();
  const [error, fail] = useState(""),
    [saving, wait] = useState(false),
    [sent, progress] = useState(0);
  const [stored, mark] = useState<string>();
  const job = useRef<AbortController | null>(null);
  const creator = info.creator!;
  const [exportScope, setExportScope] = useState({ input, client, source, file, creator, installation: info.installation, material });
  if (exportScope.input !== input || exportScope.client !== client || exportScope.source !== source || exportScope.file !== file || exportScope.creator !== creator || exportScope.installation !== info.installation || exportScope.material !== material) {
    setExportScope({ input, client, source, file, creator, installation: info.installation, material });
    fail("");
    show(undefined);
  }
  useEffect(() => {
    if (!input) return;
    const scan = new AbortController();
    (async () => {
      const usage = await client.driveUsage();
      if (file.size > (usage.maxFileBytes ?? 5 * 1024 ** 3)) throw new Error("oversize");
      if (!creator.extensions.some((ext) => input.name.toLowerCase().endsWith(ext) && input.name.length > ext.length))
        throw new Error("extension");
      const { storage } = await fileDigests(file, scan.signal);
      const result = await client.files({
        op: "productDestination",
        source,
        installation: info.installation,
        ...(material ? { material } : {}),
        destination: { ...input.to, name: input.name, bytes: file.size, mediaType: creator.type, sha256: storage },
      });
      if (!scan.signal.aborted) show({ result, usage });
    })().catch((e) => {
      if (!scan.signal.aborted)
        fail(
          e.message === "oversize"
            ? "The file exceeds this account’s upload limit."
            : e.message === "extension"
              ? "Keep a supported file extension such as " + creator.extensions[0] + "."
              : "Unable to verify this folder. Check your access and the app connection.",
        );
    });
    return () => {
      scan.abort();
      job.current?.abort();
    };
  }, [input, client, source, file, creator, info.installation, material]);
  const close = () => {
    if (!saving) complete("canceled");
  };
  if (!input)
    return (
      <SaveToFiles
        onClose={close}
        input={{ name: file.name, product: info.name + " · " + info.origin, choose: (name, to) => choose({ name, to }) }}
      />
    );
  const cost = review && incrementalCost(review.usage, file.size);
  const over =
    !!review && !!cost && (cost.amount > review.usage.quota || (review.usage.writesHeld && cost.amount > (review.usage.freeBytes ?? 0)));
  const save = async () => {
    if (!input || !review || saving || over || stored) return;
    wait(true);
    fail("");
    const operation = new AbortController();
    job.current = operation;
    let created = false;
    try {
      const approval = review.result.approval;
      const saved = await uploadFile(
        client,
        new File([file], input.name, { type: creator.type }),
        { actor: source.actor, ...input.to, product: approval },
        { signal: operation.signal, onProgress: progress },
      );
      mark(saved.id);
      created = true;
      const receipt = await client.files({ op: "productCreated", approval, id: saved.id });
      complete("saved", receipt);
    } catch {
      fail(
        created
          ? "Saved, but the version or access could not be verified. No reference was returned. Check Files before trying again."
          : "Couldn’t confirm the upload. Check Files before retrying. The folder, connection or available storage may have changed.",
      );
    } finally {
      wait(false);
      job.current = null;
    }
  };
  return (
    <Modal
      open
      onClose={close}
      title="Review save"
      footer={
        <>
          <Button onClick={saving ? () => job.current?.abort() : close}>{saving ? "Stop upload" : stored ? "Close" : "Cancel"}</Button>
          {!stored && (
            <>
              <Button
                disabled={saving}
                onClick={() => {
                  choose(undefined);
                  show(undefined);
                  fail("");
                }}
              >
                Change folder
              </Button>
              <Button variant="primary" disabled={!review || !!over || !!error} loading={saving} onClick={() => void save()}>
                Save to Files
              </Button>
            </>
          )}
        </>
      }
    >
      <div className="product-review">
        <Origin info={info} />
        {review?.result.origin?.original && (
          <div>
            <h3>Save as a separate file</h3>
            <p>
              Made from <bdi>{review.result.origin.original.name}</bdi> · version {review.result.origin.original.version}. The original and its
              permissions stay unchanged.
            </p>
          </div>
        )}
        {review?.result.origin?.responses && (
          <div>
            <h3>Form responses</h3>
            <p>
              Only you will see the link to responses in File details. Responses stay with {info.name} at {info.origin}. People with access to
              this folder will see the saved file.
            </p>
          </div>
        )}
        <section className="product-object">
          <JigFileText aria-hidden />
          <div>
            <strong>{input.name}</strong>
            <small>
              {displayBytes(file.size)} · {creator.type} · {creator.label}
            </small>
          </div>
        </section>
        {review && cost ? (
          <>
            <section>
              <h3>{review.result.place}</h3>
              <p>
                {review.result.access.length
                  ? (review.result.audience === "Only you" ? "You" : review.result.audience) +
                    " can open the copy. It also inherits these folder settings."
                  : review.result.audience + " can open this copy."}
              </p>
              {review.result.access.map((a, i) => (
                <p key={i}>
                  {accessNames[a.kind]} · {a.count} · {a.role}
                </p>
              ))}
            </section>
            <p>
              After saving, you’ll use up to {displayBytes(cost.amount)} of {displayBytes(review.usage.quota)}.{" "}
              {cost.monthly > 0 &&
                "Estimated " + dollars(cost.monthly) + " over 30 days, including up to " + dollars(cost.increase) + " more today."}
            </p>
            <p>
              {info.name} will receive the file name, type, size and a reference to the saved version. It gets no new access to the file or
              folder.
            </p>
            {over && <p role="alert">Free up space or check your storage budget to continue.</p>}
          </>
        ) : (
          !error && <p role="status">Checking file, folder and storage…</p>
        )}
        {saving && <progress aria-label="Uploading" max={file.size || 1} value={sent} />}
        {error && <p role="alert">{error}</p>}
      </div>
    </Modal>
  );
}

function ShareRequest({ source, info, offer, complete }: WindowTask & { offer: Extract<Offer, { id: string }> }) {
  const client = useClient();
  const roster = useResource("members", (c) => c.members());
  const [recipients, set] = useState(offer.recipients),
    [query, find] = useState("");
  const [error, fail] = useState(""),
    [busy, wait] = useState(false),
    [plan, show] = useState<ProductReplies["productShare"]>();
  const item = useResource("files:product:" + offer.id, (c) => c.driveFile(offer.id));
  const all = (roster.data?.members ?? []).filter((m) => !m.invited && m.id !== source.actor.person);
  const available = all
    .filter(
      (m) =>
        !recipients.some((r) => r.userId === m.id) && (!query || [m.name, m.email].join(" ").toLowerCase().includes(query.trim().toLowerCase())),
    )
    .slice(0, 6);
  const ready = !!recipients.length && recipients.every((r) => all.some((m) => m.id === r.userId)) && !!item.data;
  const close = () => {
    if (!busy) complete("canceled");
  };
  function change(next: ProductRecipient[]) {
    set(next);
    show(undefined);
    fail("");
  }
  async function apply() {
    if (busy || !ready) return;
    wait(true);
    fail("");
    try {
      const result = await client.files({
        op: "productShare",
        source,
        installation: info.installation,
        id: offer.id,
        recipients,
        ...(plan ? { confirm: plan.confirm } : {}),
      });
      if (result.status === "review") show(result);
      else complete(result.status);
    } catch {
      show(undefined);
      fail("Check the file, recipients and app connection. Access may have changed or sharing may be restricted.");
    } finally {
      wait(false);
    }
  }
  const changes = plan?.recipients.filter((r) => r.change).length;
  return (
    <Modal
      open
      title={plan ? "Review access" : "Share from Files"}
      onClose={close}
      footer={
        <>
          <Button onClick={close} disabled={busy}>
            Cancel
          </Button>
          {plan && (
            <Button disabled={busy} onClick={() => show(undefined)}>
              Edit people
            </Button>
          )}
          <Button variant="primary" disabled={!ready} loading={busy} onClick={() => void apply()}>
            {plan ? (changes ? "Grant access" : "Return unchanged") : "Review access"}
          </Button>
        </>
      }
    >
      <div className="product-review">
        <Origin info={info} />
        <section className="product-object">
          <JigFileText aria-hidden />
          <div>
            <strong>{plan?.name ?? item.data?.item.name ?? (item.error ? "File unavailable" : "Opening file…")}</strong>
            <small>{plan ? "Version " + plan.version : "Choose up to eight workspace members"}</small>
          </div>
        </section>
        {roster.error && <p role="alert">Workspace members could not be loaded.</p>}
        {recipients.map((r, i) => {
          const person = all.find((m) => m.id === r.userId),
            step = plan?.recipients[i];
          const name = person?.name ?? "Unavailable member";
          return (
            <div className="product-person" key={r.userId}>
              <div>
                <strong>{name}</strong>
                <small>{person?.email}</small>
              </div>
              {step ? (
                <div>
                  <strong>{step.change ? roleNames[step.current] + " → " + roleNames[step.role] : "Keep " + step.current}</strong>
                  <small>
                    {step.expiresAt ? "Until " + new Date(step.expiresAt).toLocaleString() : step.change ? "No expiry" : "No change"}
                  </small>
                </div>
              ) : (
                <>
                  <Select
                    disabled={busy}
                    value={r.role}
                    aria-label={"Role for " + name}
                    onValueChange={(nextValue) => change(recipients.map((x) => (x === r ? { ...r, role: nextValue as ProductRecipient["role"] } : x)))}
                  >
                    <option value="viewer">Viewer</option>
                    <option value="commenter">Commenter</option>
                    <option value="editor">Editor</option>
                  </Select>
                  <InlineAction
                    type="button"
                    className="files-link"
                    disabled={busy}
                    onClick={() => change(recipients.filter((x) => x !== r))}
                    aria-label={"Remove " + name}
                  >
                    <JigX aria-hidden size={16} />
                  </InlineAction>
                </>
              )}
            </div>
          );
        })}
        {!plan && recipients.length < 8 && (
          <>
            <Input
              disabled={busy}
              aria-label="Add workspace member"
              placeholder="Add workspace member"
              type="search"
              value={query}
              onChange={(e) => find(e.target.value)}
            />
            {available.map((m) => (
              <RowAction
                type="button"
                disabled={busy}
                className="product-add"
                key={m.id}
                onClick={() => {
                  change([...recipients, { userId: m.id, role: "viewer" }]);
                  find("");
                }}
              >
                Add {m.name} · {m.email}
              </RowAction>
            ))}
            {!available.length && query && <p>No other members found.</p>}
          </>
        )}
        <p>
          {plan
            ? changes
              ? "Access applies to this file and its future versions. No invitation email will be sent."
              : "Everyone already has the requested access or a higher role."
            : "Suggestions from the app are editable. Review existing permissions before granting access."}
        </p>
        <p>{info.name} receives only the outcome. Your member list, roles and changes stay in Admetos.</p>
        {error && <p role="alert">{error}</p>}
      </div>
    </Modal>
  );
}
