import { InlineAction, RowAction } from "../../../components/actions";
import type { DriveItem, DriveSpaceChoice, DriveCopyPlan } from "../../../client/types";
import { useShell } from "../../../shell";
import { useClient, useResource } from "../../../lib/data";
import { useState } from "react";
import { spaceOptions, driveKey } from "./locations";
import { isValidName } from "../formats";
import { ClientError } from "../../../client/port";
import { Button, ERROR_COPY, InputField, Modal, Select, inputCls } from "../../../components/ui";
import { usePages } from "../paging";
import { Destinations } from "../destinations";
import { Load } from "../../../components/load";
import { Folder } from "../../../components/icons";
import { EmptyNote } from "../../../components/page";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Where a file goes: walk the folders of its space and move it to the one shown. */
export function MoveSheet({
  item,
  verb = "Move",
  space: origin,
  start,
  onClose,
  onMove,
  onTeam,
  exclude,
  onFolder,
}: {
  item: DriveItem;
  exclude?: string[];
  verb?: "Move" | "Copy" | "Add shortcut";
  space: DriveSpaceChoice;
  start: string | null;
  onClose: () => void;
  onMove: (to: string | null, toName: string, space: DriveSpaceChoice) => Promise<boolean>;
  onTeam?: () => void;
  onFolder?: () => void;
}) {
  const { viewer } = useShell();
  const client = useClient();
  const personal = viewer?.workspace.personal ?? true;
  const copying = verb !== "Move";
  // A shared item may have a parent the recipient cannot even see. Start
  // its copy in the recipient's personal space, away from the workspace.
  const ownCopy = copying && (item.readOnly || !item.space || item.app !== "drive");
  const [space, setSpace] = useState<DriveSpaceChoice>(ownCopy ? (personal ? "workspace" : "private") : origin);
  const [at, setAt] = useState<string | null>(ownCopy ? null : start);
  const wantsSpaces = !personal && copying;
  const members = useResource(wantsSpaces ? "members" : "members:none", (c) =>
    wantsSpaces ? c.members() : Promise.resolve({ members: [], teams: [] }),
  );
  const choices = spaceOptions(members.data ?? null, viewer?.person.id);
  if (!choices.some((c) => c.value === space)) choices.push({ value: space, label: "Team" });
  const rootName = personal ? "My files" : (choices.find((c) => c.value === space)?.label ?? "My files");
  const [folderName, setFolderName] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [createError, setCreateError] = useState("");
  const newFolder = async () => {
    if (!folderName || !isValidName(folderName) || saving) return;
    setSaving(true);
    setCreateError("");
    try {
      const created = await client.driveNewFolder({
        name: folderName.trim(),
        parent: at,
        ...(at ? {} : { space }),
        ...(viewer ? { actor: { workspace: viewer.workspace.id, person: viewer.person.id } } : {}),
      });
      r.reload();
      setFolderName(undefined);
      setAt(created.id);
      onFolder?.();
    } catch (err) {
      setCreateError(err instanceof ClientError ? ERROR_COPY[err.code] : "Couldn’t create the folder. Try again.");
    } finally {
      setSaving(false);
    }
  };
  const where = at ? { folder: at } : space !== "workspace" ? { space } : {};
  const { resource: r, more, loading, error } = usePages("move:" + driveKey(where), where);
  // Copying a folder: how much it holds, counted by planning the copy. That stores a plan, which changes no file
  // and is swept when it expires; nothing is made until the copy.
  const counted = useResource(
    verb === "Copy" && item.kind === "folder" ? `drive:copy-count:${item.id}:${space}` : "drive:copy-count:none",
    (c) =>
      verb === "Copy" && item.kind === "folder"
        ? c.drivePlanCopy(item.id, { space, folder: space === origin && !ownCopy ? start : null })
        : Promise.resolve(null),
  );
  const plan: DriveCopyPlan | null = counted.status === "ready" ? counted.data : null;
  const v = r.status === "ready" ? r.data : null;
  const up = v?.path.at(-1)?.id ?? null;
  const excluded = !!at && (exclude?.includes(at) || v?.path.some((f) => exclude?.includes(f.id)));
  const valid = !!v && v.writable !== false && !excluded && (v.folder?.id ?? null) === at;
  return (
    <Modal
      open
      onClose={() => {
        if (!saving) onClose();
      }}
      title={`${verb} ${item.name}`}
      footer={
        <>
          <Button disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={
              saving ||
              folderName !== undefined ||
              !valid ||
              !v ||
              v.writable === false ||
              (v.folder?.id ?? null) !== at ||
              (verb === "Move" && at === start && !item.id.startsWith("bulk:")) ||
              (verb === "Copy" && item.kind === "folder" && !plan)
            }
            onClick={() => {
              onClose();
              void onMove(at, v?.folder?.name ?? rootName, space);
            }}
          >
            {plan ? `Copy ${plural(plan.count, "item")} here` : `${verb} here`}
          </Button>
        </>
      }
    >
      <div>
        {onTeam && (
          <InlineAction className="files-link mb-3" disabled={saving} onClick={onTeam}>
            Move to team library…
          </InlineAction>
        )}
        {wantsSpaces && (
          <label className="block text-[13px] mb-3">
            {verb === "Add shortcut" ? "Shortcut location" : "Copy to"}
            <Select
              className="mt-1"
              value={space}
              disabled={saving}
              onValueChange={(nextValue) => {
                setSpace(nextValue as DriveSpaceChoice);
                setAt(null);
                setFolderName(undefined);
                setCreateError("");
              }}
            >
              {choices.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </Select>
          </label>
        )}
        {verb === "Add shortcut" && <p className="t-meta mb-3">Shortcuts are only visible to you. They never grant access.</p>}
        {wantsSpaces && verb === "Copy" && space !== "private" && (
          <p className="t-meta mb-3 text-muted-foreground">
            {space === "workspace" ? "Everyone in the workspace can see this copy." : "Members of this team can see the copy."}
          </p>
        )}
        <Destinations
          origin={origin}
          across={copying}
          exclude={exclude ?? []}
          disabled={saving}
          select={(d) => {
            setSpace(d.space ?? origin);
            setAt(d.id);
            setFolderName(undefined);
            setCreateError("");
          }}
        />
        {excluded && (
          <p role="alert" className="text-destructive mb-2">
            Choose a folder outside the selected items.
          </p>
        )}
        {verb !== "Add shortcut" && at && (
          <p className="t-meta mb-2 text-muted-foreground">Anyone with access to the destination folder may see these items.</p>
        )}
        {v?.path.length ? (
          <nav className="files-move-path" aria-label="Destination path">
            <RowAction type="button" disabled={saving} onClick={() => setAt(null)}>
              {rootName}
            </RowAction>
            {v.path.map((f) => (
              <RowAction type="button" key={f.id} disabled={saving} onClick={() => setAt(f.id)}>
                {" "}
                / {f.name}
              </RowAction>
            ))}
          </nav>
        ) : null}
        {counted.status === "error" && (
          <p className="text-destructive" role="alert">
            Couldn’t count this folder. Check your access and its size.
          </p>
        )}
        {plan?.left ? (
          <p className="t-meta mb-3 text-muted-foreground">
            {plan.left} {plan.left === 1 ? "file" : "files"} still being checked won&apos;t be copied.
          </p>
        ) : null}
        <div className="mb-2 flex items-center gap-2">
          {at ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={saving}
              onClick={() => {
                setFolderName(undefined);
                setCreateError("");
                setAt(up);
              }}
            >
              ‹ Back
            </Button>
          ) : null}
          <span className="t-meta truncate text-faint">{v?.folder?.name ?? rootName}</span>
          {valid && folderName === undefined && (
            <Button
              size="sm"
              className="ml-auto shrink-0"
              onClick={() => {
                setFolderName("");
                setCreateError("");
              }}
            >
              New folder
            </Button>
          )}
        </div>
        {folderName !== undefined && (
          <form
            className="mb-2 flex items-center gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              void newFolder();
            }}
          >
            <InputField
              autoFocus
              aria-label="New folder name"
              maxLength={255}
              className={inputCls + " min-w-0"}
              value={folderName}
              placeholder="Folder name"
              disabled={saving}
              onChange={(e) => setFolderName(e.target.value)}
            />
            <Button
              size="sm"
              variant="ghost"
              disabled={saving}
              onClick={() => {
                setFolderName(undefined);
                setCreateError("");
              }}
            >
              Cancel
            </Button>
            <Button size="sm" type="submit" disabled={!isValidName(folderName)} loading={saving}>
              Create
            </Button>
          </form>
        )}
        {createError && (
          <p role="alert" className="text-destructive">
            {createError}
          </p>
        )}
        <Load r={r} rows={4}>
          {(list) => {
            const folders = list.items.filter((d) => d.kind === "folder" && d.id !== item.id && !exclude?.includes(d.id) && !d.readOnly);
            return folders.length ? (
              <ul className="divide-y divide-border">
                {folders.map((f) => (
                  <li key={f.id}>
                    <InlineAction
                      type="button"
                      className="cell-link w-full py-2 text-left"
                      disabled={saving}
                      onClick={() => {
                        setFolderName(undefined);
                        setCreateError("");
                        setAt(f.id);
                      }}
                    >
                      <span className="file-tile rounded-lg" data-kind="folder">
                        <Folder size={16} />
                      </span>
                      <span className="cell-t">{f.name}</span>
                    </InlineAction>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyNote>No folders in here.</EmptyNote>
            );
          }}
        </Load>
        {error && (
          <p className="text-destructive" role="alert">
            {error}
          </p>
        )}
        {v?.cursor && v.items.filter((d) => d.kind === "folder").length >= 100 && (
          <Button loading={loading} size="sm" onClick={() => void more()}>
            Load more folders
          </Button>
        )}
      </div>
    </Modal>
  );
}
