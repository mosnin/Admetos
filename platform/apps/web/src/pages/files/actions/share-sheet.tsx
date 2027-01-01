import { InlineAction } from "../../../components/actions";
import { lazy, useState, useRef, Suspense } from "react";
import { useClient, useResource } from "../../../lib/data";
import { failed } from "./feedback";
import { Button, CheckField, InputField, Modal, Select, TextControl, cx, inputCls } from "../../../components/ui";
import type { DriveItem, DriveShareView, DriveGranteeInput } from "../../../client/types";
import { useExpiry, ExpiryField } from "../expiry-field";
import { baseAudience, AccessLine } from "../access";
import { DeliveryControls } from "../delivery";
import { Shares } from "./shares";
import { ConnectedApps } from "../picker";
import { InviteAccounts } from "../invitations";
import { PersonPicker } from "../people";
import { FileArt, FolderArt } from "../../../components/file-art";
import { Calendar, ChevronDown, Mail, ShieldCheck, SegmentedControl } from "../../../../.apollo/build/controls";
import "./share-sheet.css";
import { Copy } from "@orbit/core/icons";

const Attendees = lazy(() => import("../attendees"));

const SharePeople = lazy(() => import("../share-people"));

type ShareTo = "team" | "person" | "agent" | "workspace" | "link" | "request";

const DAYS = ["1", "7", "30", "90"] as const;

/** A file request ends within 30 days. */
const UploadLinks = lazy(() => import("../upload-links").then((m) => ({ default: m.UploadLinks })));

const REQUEST_DAYS = ["1", "7", "30"] as const;

export { mayAllowEditLinks } from "./people";

// Turning edit links off ends every edit link in the workspace, and turning them back on brings none back, so it is said before it is done.
function ShareChoice<T extends string>({label,value,options,onChange}: {
  label: string;
  value: T;
  options: {value: T; label: string}[];
  onChange: (value:T) => void;
}) {
  return (
    <div className="share-choice">
      <span>{label}</span>
      <SegmentedControl fullWidth size="md" aria-label={label} variant="tray" value={value} options={options} onChange={onChange} />
    </div>
  );
}

export function EndEditLinksSheet({
  workspace,
  count,
  onDone,
  onClose,
}: {
  workspace: string;
  count: number;
  onDone: () => void;
  onClose: () => void;
}) {
  const client = useClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const end = async () => {
    setBusy(true);
    setError(null);
    try {
      await client.driveSetEditLinks(false);
      onDone();
      onClose();
    } catch (e) {
      setError(failed(e, "Turning off edit links"));
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={`Turn off edit links for ${workspace}?`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="danger" disabled={busy} onClick={() => void end()}>
            Turn off
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2 text-[0.8125rem]">
        <p>{count === 0 ? "No edit links are open." : `Ends ${count} edit ${count === 1 ? "link" : "links"}.`}</p>
        {error ? <p className="text-destructive">{error}</p> : null}
      </div>
    </Modal>
  );
}

/** Share an item with an account, a group, the workspace or a link. */
export function ShareSheet({
  item,
  recipient,
  solo,
  workspace,
  editLinks,
  manager,
  onEditLinks,
  onChange,
  onClose,
}: {
  item: DriveItem;
  recipient?: { kind: "person" | "agent"; id: string };
  solo: boolean;
  workspace: string;
  editLinks: boolean;
  manager: boolean;
  onEditLinks: () => void;
  onChange: () => void;
  onClose: () => void;
}) {
  const client = useClient();
  const visitPolicy = useResource("files:policy", (c) => c.files({ op: "policy" }));
  const [external, outside] = useState(false);
  const [meeting, attend] = useState(false);
  const [many, selectMany] = useState(false);
  const [notify, setNotify] = useState(false),
    [message, setMessage] = useState(""),
    expiry = useExpiry();
  const rules = useResource("files:sharing:" + item.id, (c) => c.files({ op: "sharing", id: item.id }));
  const limited = !!item.limited || rules.data?.limited;
  const readOnly = rules.data?.canShare === false;
  const audience = rules.data?.audience ?? [];
  const pauseGrants = audience.includes("share");
  const teamInternal = item.space?.startsWith("team:") && !manager;
  const pauseInvites = pauseGrants || audience.includes("external") || !!teamInternal;
  const changeRules = async (editorsCanShare: boolean) => {
    setBusy(true);
    setError(null);
    try {
      rules.set(await client.files({ op: "sharing", id: item.id, editorsCanShare }));
      onChange();
    } catch (e) {
      setError(failed(e, "Updating sharing settings"));
    } finally {
      setBusy(false);
    }
  };
  const isFile = item.kind !== "folder";
  const detail = useResource(isFile ? `drive:file-shares:${item.id}` : `drive:folder-shares:${item.id}`, (c) =>
    isFile ? c.driveFile(item.id).then((d) => d.shares) : c.driveFolderShares(item.id),
  );
  const members = useResource("members", (c) => c.members());
  const agents = useResource("agents", (c) => c.agents());
  const [to, setTo] = useState<ShareTo>(recipient?.kind ?? (solo ? (item.app === "drive" || isFile ? "link" : "agent") : "person"));
  const [who, setWho] = useState(recipient?.id ?? "");
  const [role, setRole] = useState<"viewer" | "commenter" | "editor">("viewer");
  const [find, setFind] = useState("");

  const [days, setDays] = useState<(typeof DAYS)[number]>("7");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [issued, setIssued] = useState<{ id: string; url: string; copied?: boolean } | null>(null);
  const linkField = useRef<HTMLInputElement>(null);
  const copyLink = async () => {
    if (!issued) return;
    linkField.current?.select();
    setError(null);
    try {
      await navigator.clipboard.writeText(issued.url);
      setIssued((value) => (value?.id === issued.id ? { ...value, copied: true } : value));
    } catch {
      setError("Select and copy the link above. This browser couldn’t copy it automatically.");
    }
  };
  // Set at once when an owner or admin allows edit links here, before the usage reload lands.
  const [allow, setAllow] = useState(editLinks);
  const [permission, trackPermission] = useState(editLinks);
  if (permission !== editLinks) {
    trackPermission(editLinks);
    setAllow(editLinks);
  }
  const [added, setAdded] = useState<DriveShareView[]>([]);
  // An invited person has no account yet, so nothing can be shared with them until they join.
  const people =
    members.status === "ready" ? members.data.members.filter((m) => !m.invited).map((m) => ({ value: m.id, label: m.name })) : null;
  const bots = (members.data?.agents ?? agents.data)?.map(a => ({ value: a.id, label: a.name })) ?? null;
  const groups = (members.data?.teams ?? []).map((t) => ({ value: t.id, label: `${t.name} (${t.members})` }));
  const choices = to === "team" ? groups : to === "person" ? people : to === "agent" ? bots : null;
  // The picker can take a name while the directory loads.
  const finding = to === "person" && members.status !== "error" && (people === null || people.length > 0);
  const picked = people?.find((p) => p.value === who)?.label ?? null;
  const [note, setNote] = useState("");
  const [history, reviewLinks] = useState(false);
  const [filesCap, setFilesCap] = useState("100");
  const [sizeCap, setSizeCap] = useState("1024");
  const invalidCaps =
    to === "request" &&
    (!/^\d+$/.test(filesCap) ||
      Number(filesCap) < 1 ||
      Number(filesCap) > 1000 ||
      !/^\d+$/.test(sizeCap) ||
      Number(sizeCap) < 1 ||
      Number(sizeCap) > 10240);
  const grantee: DriveGranteeInput | null =
    to === "request"
      ? null
      : to === "workspace"
        ? { kind: "workspace" }
        : to === "link"
          ? { kind: "link", days: Number(days) }
          : who.trim()
            ? { kind: to, id: who.trim() }
            : null;
  // A link that would edit, in a workspace whose links may not: the workspace has to allow it first.
  const blocked = to === "link" && role === "editor" && !allow;
  const prevented =
    pauseGrants ||
    (to === "agent" && audience.includes("apps")) ||
    ((to === "link" || to === "request") && pauseInvites) ||
    (to === "link" && audience.includes("download"));
  const existing =
    (to === "person" || to === "agent" || to === "team") && !!who && detail.data?.some((x) => x.kind === to && x.ref === who);
  const verified = !who || !["person", "agent", "team"].includes(to) || choices?.some((choice) => choice.value === who);
  const ready =
    verified &&
    !invalidCaps &&
    !expiry.error &&
    !existing &&
    rules.data?.canShare === true &&
    !rules.error &&
    !prevented &&
    !blocked &&
    !issued &&
    (to === "request" || grantee !== null);
  const known = detail.status === "ready" ? detail.data : [];
  const shares = [...known, ...added.filter((x) => !known.some((k) => k.id === x.id))];
  const share = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = grantee
        ? await client.driveShare(item.id, grantee, role, {
            ...(grantee.kind === "person" && notify ? { message } : {}),
            ...(["person", "agent", "team"].includes(grantee.kind) && expiry.value ? { expiresAt: expiry.value } : {}),
          })
        : await client.driveRequestFiles(item.id, {
            days: Number(days),
            maxFiles: Number(filesCap),
            maxBytes: Number(sizeCap) * 1024 ** 2,
            ...(note.trim() ? { note: note.trim() } : {}),
          });
      setAdded((a) => [...a, r.share]);
      detail.reload();
      setIssued(r.linkUrl ? { id: r.share.id, url: r.linkUrl } : null);
      setWho("");
      setFind("");
      setNote("");
      setMessage("");
      setNotify(false);
      expiry.reset();
      onChange();
    } catch (e) {
      setError(failed(e, "Sharing"));
    }
    setBusy(false);
  };
  const allOptions: { value: ShareTo; label: string }[] = [
    ...(solo
      ? []
      : [
          { value: "workspace" as const, label: "Workspace" },
          { value: "person" as const, label: "Person" },
          ...(groups.length ? [{ value: "team" as const, label: "Team" }] : []),
        ]),
    { value: "agent", label: "Agent" },
    ...(isFile || item.app === "drive" ? [{ value: "link" as const, label: "Link" }] : []),
  ];
  const options = limited
    ? allOptions.filter((o) => o.value === "person" || o.value === "team")
    : teamInternal
      ? allOptions.filter((o) => o.value !== "link" && o.value !== "request")
      : allOptions;
  return (
    <Modal
      open
      onClose={onClose}
      title={<span className="share-file-name">{isFile ? <FileArt name={item.name} size={28} /> : <FolderArt />}<span>Share <bdi>{item.name}</bdi></span></span>}
      footer={
        <>
          <Button onClick={onClose}>Done</Button>
          {!external && !issued && !readOnly && !pauseGrants && (
            <Button variant="primary" disabled={!ready || busy} onClick={() => void share()}>
              {to === "request" ? "Create upload link" : to === "link" ? "Create link" : "Share"}
            </Button>
          )}
        </>
      }
    >
      <div className="files-share flex flex-col gap-4" aria-busy={busy} inert={busy}>
        <p className="files-scope">
          {limited
            ? "Limited access · Only the owner can share with workspace members or teams. Parent links and public links do not apply."
            : baseAudience(item, workspace, solo)}
        </p>
        {rules.error && (
          <p role="alert">
            Sharing settings are unavailable.{" "}
            <InlineAction className="files-link" onClick={rules.reload}>
              Retry
            </InlineAction>
          </p>
        )}
        {rules.data?.inherited && <p className="files-notice">A parent folder limits changes to managers.</p>}
        {readOnly ? (
          <>
            <p className="files-notice">Ask a manager to change access.</p>
            <Shares id={item.id} shares={shares} />
          </>
        ) : (
          <>
            {isFile && item.app === "drive" && !limited && <ConnectedApps file={item.id} refresh={onChange} />}
            {!isFile && !external && !limited && !teamInternal && item.app === "drive" && !item.sharedSpace && rules.data?.canShare && (
              <div>
                <InlineAction type="button" className="files-link" onClick={() => reviewLinks(true)}>
                  Upload history
                </InlineAction>
              </div>
            )}
            {history && (
              <Suspense fallback={<p role="status">Opening upload history…</p>}>
                <UploadLinks
                  folder={item.id}
                  name={item.name}
                  close={() => reviewLinks(false)}
                  revoked={(id) => {
                    setIssued((value) => (value?.id === id ? null : value));
                    setAdded((list) => list.filter((s) => s.id !== id));
                    detail.reload();
                    onChange();
                  }}
                />
              </Suspense>
            )}
            {!teamInternal && item.app === "drive" && !limited && (
              <div className="share-source">
                <Button size="sm" className="share-alternate" onClick={() => outside(!external)}>
                  <Mail size={16} />
                  {external
                    ? "‹ Other sharing options"
                    : pauseInvites
                      ? "Review existing invitations"
                      : isFile && visitPolicy.data?.visitorCodes
                        ? "Invite an account or guest by email"
                        : "Invite an Admetos account by email"}
                </Button>
              </div>
            )}
            {!external && !pauseGrants && item.app === "drive" && (!solo || !pauseInvites) && (
              <div className="share-source">
                <Button
                  size="sm"
                  className="share-alternate"
                  disabled={!rules.data?.canShare || !!rules.error}
                  onClick={() => attend(true)}
                >
                  <Calendar size={16} /> Share with meeting attendees
                </Button>
              </div>
            )}
            {many && members.data && (
              <Suspense fallback={<p role="status">Opening people…</p>}>
                <SharePeople
                  item={item}
                  directory={members.data}
                  initial={{ who: to === "person" ? who : "", role, expires: expiry.value, notify, message }}
                  refresh={() => {
                    members.reload();
                    detail.reload();
                    rules.reload();
                    onChange();
                  }}
                  close={(shared) => {
                    selectMany(false);
                    if (shared) {
                      setWho("");
                      setFind("");
                      setMessage("");
                      setNotify(false);
                      expiry.reset();
                    }
                  }}
                />
              </Suspense>
            )}
            {meeting && (
              <Suspense fallback={<p>Opening meeting review…</p>}>
                <Attendees
                  item={item}
                  shares={shares}
                  canInvite={!!rules.data?.manager}
                  internalOnly={!!limited || pauseInvites}
                  close={() => attend(false)}
                  refresh={() => {
                    detail.reload();
                    onChange();
                  }}
                />
              </Suspense>
            )}
            {external ? (
              <InviteAccounts paused={pauseInvites} item={item.id} folder={!isFile} refresh={onChange} />
            ) : pauseGrants ? (
              <p className="files-notice">Workspace rules prevent new access. You can still remove existing access.</p>
            ) : (
              <>
                <ShareChoice
                  label="Share with"
                  value={to === "request" ? "link" : to}
                  onChange={(v) => {
                    setTo(v);
                    setNotify(false);
                    setMessage("");
                    expiry.reset();
                    setWho("");
                    setFind("");
                    setIssued(null);
                    if (v === "link") setRole("viewer");
                    if (v === "request" && days === "90") setDays("30");
                  }}
                  options={options}
                />
                {prevented && (
                  <p className="files-notice">
                    File or workspace restrictions prevent sharing this way. Choose a different audience or contact the manager.
                  </p>
                )}
                {finding ? (
                  <>
                    <PersonPicker
                      directory={members.data}
                      find={find}
                      setFind={setFind}
                      who={who}
                      pick={setWho}
                      omit={shares.flatMap((s) => (s.kind === "person" && s.ref ? [s.ref] : []))}
                    />
                    {item.app === "drive" &&
                      !recipient &&
                      !solo &&
                      rules.data?.canShare &&
                      !rules.error &&
                      !pauseGrants &&
                      people &&
                      people.length > 2 && (
                        <div>
                          <InlineAction type="button" className="files-link" disabled={!!expiry.error} onClick={() => selectMany(true)}>
                            {picked ? "Add another person" : "Share with several people"}
                          </InlineAction>
                        </div>
                      )}
                  </>
                ) : to === "person" || to === "agent" || to === "team" ? (
                  choices?.length ? (
                    <Select
                      aria-label={to === "team" ? "Team" : to === "person" ? "Person" : "Agent"}
                      value={who}
                      onValueChange={setWho}
                    >
                      <option value="">{to === "team" ? "Choose a team" : to === "person" ? "Choose a person" : "Choose an agent"}</option>
                      {choices.map(choice => <option value={choice.value} key={choice.value}>{choice.label}</option>)}
                    </Select>
                  ) : members.status === "loading" ? (
                    <p role="status">Loading workspace directory…</p>
                  ) : members.error || !choices ? (
                    <p className="files-notice">The directory is unavailable. <Button size="sm" onClick={members.reload}>Retry</Button></p>
                  ) : (
                    <p className="files-notice">{to === "agent" ? "No active agents in this workspace." : to === "team" ? "No teams in this workspace." : "No other members in this workspace."}</p>
                  )
                ) : null}
                {!isFile && (to === "link" || to === "request") && (
                  <>
                    <ShareChoice
                      label="Link access"
                      value={to}
                      onChange={(mode) => {
                        setTo(mode);
                        setIssued(null);
                        setRole("viewer");
                        if (mode === "request" && days === "90") setDays("30");
                      }}
                      options={[
                        { value: "link", label: "View link" },
                        { value: "request", label: "Upload link" },
                      ]}
                    />
                    <p className="t-meta text-muted-foreground">
                      {to === "request"
                        ? "Anyone with this link can send files here. They can’t see what’s in the folder."
                        : "Anyone with this link can view and download files in this folder and its subfolders, including files added before it expires. They can’t make changes."}
                    </p>
                  </>
                )}
                {to === "link" && isFile ? (
                  // An edit link (ADR 0053 decision 24) lasts a week at most.
                  <ShareChoice
                    label="Access"
                    value={role}
                    onChange={(v) => {
                      setIssued(null);
                      setRole(v);
                      if (v === "editor" && Number(days) > 7) setDays("7");
                    }}
                    options={[
                      { value: "viewer", label: "Can view" },
                      { value: "editor", label: "Can edit" },
                    ]}
                  />
                ) : null}
                {to === "link" && isFile && !blocked && (
                  <p className="share-audience">
                    Anyone with the link can {role === "editor" ? "edit" : "view and download"} this file for {days === "1" ? "1 day" : days + " days"}.
                  </p>
                )}
                {blocked ? (
                  // Whether links may allow editing at all is the workspace's choice, so it is asked about the workspace, by name.
                  manager ? (
                    <div className="flex items-center justify-between gap-3 rounded-lg bg-muted px-3 py-2.5 text-[0.8125rem]">
                      <span className="min-w-0">Allow edit links in {workspace}?</span>
                      <Button
                        size="sm"
                        disabled={busy}
                        onClick={() => {
                          setError(null);
                          setBusy(true);
                          client.driveSetEditLinks(true).then(
                            () => {
                              setAllow(true);
                              setBusy(false);
                              onEditLinks();
                            },
                            (err: unknown) => {
                              setBusy(false);
                              setError(failed(err, "Allowing edit links"));
                            },
                          );
                        }}
                      >
                        Allow
                      </Button>
                    </div>
                  ) : (
                    <p className="text-[0.8125rem] text-muted-foreground">Ask an owner to allow edit links.</p>
                  )
                ) : null}
                {to === "link" || to === "request" ? (
                  <ShareChoice
                    label="Link lasts"
                    value={days}
                    onChange={(v) => {
                      setIssued(null);
                      setDays(v);
                    }}
                    options={(to === "request"
                      ? REQUEST_DAYS
                      : to === "link" && role === "editor"
                        ? DAYS.filter((d) => Number(d) <= 7)
                        : DAYS
                    ).map((d) => ({ value: d, label: d === "1" ? "1 day" : `${d} days` }))}
                  />
                ) : (
                  <ShareChoice
                    label="Access"
                    value={role}
                    onChange={setRole}
                    options={[
                      { value: "viewer", label: "Can view" },
                      { value: "commenter", label: "Can comment" },
                      { value: "editor", label: "Can edit" },
                    ]}
                  />
                )}
                {existing && (
                  <p className="files-notice">
                    This {to} already has direct access. Use Change under Shared with to adjust their role or expiry.
                  </p>
                )}
                {!existing && to === "person" && picked && (
                  <AccessLine key={who} id={item.id} user={who} proposed={role} expires={expiry.value} />
                )}
                {!existing && to === "agent" && /^agt_[A-Za-z0-9_]{8,64}$/.test(who) && (
                  <AccessLine key={who} id={item.id} agent={who} proposed={role} expires={expiry.value} />
                )}
                {!existing && (to === "person" || to === "agent" || to === "team") && who && (
                  <div className="files-form-stack">
                    {to === "team" && (
                      <p>
                        Everyone on this team, including future members, gets this role. Leaving the team ends this grant for that person.
                        Other access still applies.
                      </p>
                    )}
                    <ExpiryField state={expiry} />
                    {to === "person" && (
                      <>
                        <CheckField checked={notify} onChange={(e) => setNotify(e.target.checked)} label="Notify in Files inbox" />
                        {notify && (
                          <label>
                            Message (optional)
                            <TextControl
                              rows={2}
                              aria-label="Share message"
                              maxLength={500}
                              value={message}
                              onChange={(e) => setMessage(e.target.value)}
                            />
                          </label>
                        )}
                      </>
                    )}
                  </div>
                )}
                {to === "request" ? (
                  <>
                    <fieldset disabled={!!issued} className="flex flex-wrap gap-3">
                      <legend className="mb-2 t-meta font-medium">Upload limits for this link</legend>
                      <label className="flex min-w-0 flex-1 flex-col gap-1.5">
                        <span className="t-meta text-faint">Files</span>
                        <InputField
                          type="number"
                          inputMode="numeric"
                          aria-label="Maximum files"
                          className={inputCls + " min-w-0 w-full"}
                          value={filesCap}
                          onChange={(e) => setFilesCap(e.target.value)}
                          min="1"
                          max="1000"
                          step="1"
                        />
                      </label>
                      <label className="flex min-w-0 flex-1 flex-col gap-1.5">
                        <span className="t-meta text-faint">Total MiB</span>
                        <InputField
                          type="number"
                          inputMode="numeric"
                          aria-label="Total upload limit in MiB"
                          className={inputCls + " min-w-0 w-full"}
                          value={sizeCap}
                          onChange={(e) => setSizeCap(e.target.value)}
                          min="1"
                          max="10240"
                          step="1"
                        />
                      </label>
                    </fieldset>
                    {invalidCaps ? (
                      <p role="alert">Choose 1–1,000 files and 1–10,240 MiB in whole numbers.</p>
                    ) : (
                      <small className="text-muted-foreground">Each upload uses space in this account. One GiB is 1,024 MiB.</small>
                    )}
                    <label className="flex flex-col gap-1.5">
                      <span className="t-meta text-faint">Note</span>
                      <InputField
                        className={inputCls}
                        value={note}
                        onChange={(e) => {
                          setIssued(null);
                          setNote(e.target.value);
                        }}
                        maxLength={200}
                        autoComplete="off"
                      />
                    </label>
                  </>
                ) : null}
                {issued ? (
                  <div className="flex flex-col gap-1.5">
                    <span className="t-meta text-faint">Copy it now. It is not shown again.</span>
                    <div className="flex items-center gap-2">
                      <InputField
                        className={cx(inputCls, "min-w-0 flex-1")}
                        ref={linkField}
                        readOnly
                        value={issued.url}
                        aria-label="Link"
                        onFocus={(e) => e.currentTarget.select()}
                      />
                      <Button variant="primary" onClick={() => void copyLink()}>
                        <Copy />
                        <span aria-live="polite">{issued.copied ? "Copied" : "Copy"}</span>
                      </Button>
                    </div>
                  </div>
                ) : null}
                {error ? (
                  <p role="alert" className="t-meta text-destructive">
                    {error}
                  </p>
                ) : null}
              </>
            )}
            {!external && shares.length ? (
              <div>
                <h3 className="t-meta mb-1.5 text-faint">Shared with</h3>
                <Shares
                  id={item.id}
                  reload={
                    pauseGrants
                      ? undefined
                      : () => {
                          detail.reload();
                          onChange();
                        }
                  }
                  shares={shares}
                  onRemove={async (s) => {
                    setError(null);
                    try {
                      await client.driveUnshare(s.id);
                      setIssued((value) => (value?.id === s.id ? null : value));
                      setAdded((a) => a.filter((x) => x.id !== s.id));
                      detail.reload();
                      onChange();
                    } catch (e) {
                      setError(failed(e, "Removing access"));
                    }
                  }}
                />
              </div>
            ) : null}
          </>
        )}
        {rules.data?.manager && (item.app === "drive" || (!limited && !rules.data.inherited)) && (
          <details className="share-restrictions">
            <summary><ShieldCheck size={16} />Sharing settings<ChevronDown size={14} /></summary>
            {rules.data?.manager && !limited && !rules.data.inherited && (
              <CheckField className="share-editors" checked={!rules.data.locked} onChange={(e) => void changeRules(e.currentTarget.checked)} label={<>Allow editors to change sharing{isFile ? "" : " in this folder and its contents"}</>} />
            )}
            {rules.data?.manager && item.app === "drive" && (
              <DeliveryControls
                item={item}
                refresh={() => {
                  rules.reload();
                  onChange();
                }}
              />
            )}
          </details>
        )}
      </div>
    </Modal>
  );
}
