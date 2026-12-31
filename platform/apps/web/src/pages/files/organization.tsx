import { InlineAction } from "../../components/actions";
import { deferredView } from "./deferred";
import { lazy, Suspense, useState } from "react";
import { useOrganizer, type Selection, forGroups } from "./organizer";
import { AppearanceDialog } from "./appearance";
import { WorkspaceChooser } from "./workspaces";
import { Button, CheckField, InputField, Modal, Select, TextControl } from "../../components/ui";
import type { FilesSettings } from "@admetos/contracts";
import { useClient } from "../../lib/data";
import { failed } from "./actions/feedback";

export { useOrganization, type Organization, Organizer, useOrganizer, forGroups } from "./organizer";
export { Place } from "./place";

const Devices = deferredView(
  "devices",
  () => import("./devices").then((m) => m.default),
  (props) => props.close(),
);
const TeamRoles = deferredView(
  "team access",
  () => import("./library-roles").then((m) => m.TeamRoles),
  (props) => props.close(),
);
const ClassificationReview = deferredView(
  "label review",
  () => import("./assist").then((m) => m.ClassificationReview),
  (props) => props.close(),
);

const Preservation = lazy(() => import("./preservation"));

const AccountCopies = lazy(() => import("./account-copies"));

const Desktop = lazy(() => import("./desktop"));

const FolderSync = lazy(() => import("./sync"));

const shortcuts = [
  ["/", "Search in Files"],
  ["Alt + J", "Jump to results"],
  ["↑  ↓  ←  →", "Move through items"],
  ["Type a name", "Jump to a match"],
  ["Enter", "Open selected item"],
  ["Space", "Toggle selection"],
  ["Shift + arrows", "Select a range"],
  ["Alt + Enter", "Inspect without opening"],
  ["Alt + P", "Preview beside the file list"],
  ["Ctrl / ⌘ + A", "Select items or review all pages"],
  ["Ctrl / ⌘ + C / X", "Copy or cut files"],
  ["Ctrl / ⌘ + V", "Paste into this folder or review files and screenshots from your device"],
  ["Ctrl / ⌘ + Shift + V", "Paste as a personal shortcut"],
  ["F2", "Rename"],
  ["Shift + F10", "Open the actions menu"],
  ["Delete", "Move to trash"],
  ["Esc", "Close preview or details"],
  ["?", "Keyboard shortcuts"],
];

export function OrganizationDialogs({ current }: { current?: string }) {
  const {
    panel,
    show,
    selection,
    select,
    group,
    editGroup,
    settings,
    save,
    personal,
    workspace,
    dismiss,
    manager,
    commands,
    desktop,
    showDesktop,
    syncRoot,
    syncFolder,
    accountCopies,
    copySource,
  } = useOrganizer();
  const close = () => {
    show(undefined);
    editGroup(undefined);
    select(undefined);
  };
  return (
    <>
      {panel === "appearance" && <AppearanceDialog settings={settings} save={save} workspace={workspace} close={close} />}
      {panel === "workspaces" && <WorkspaceChooser close={close} />}
      {panel === "keys" && (
        <Modal open title="Keyboard shortcuts" onClose={close}>
          <dl className="files-key-guide">
            {shortcuts.map(([key, action]) => (
              <div key={key}>
                <dt>{action}</dt>
                <dd>
                  <kbd>{key}</kbd>
                </dd>
              </div>
            ))}
          </dl>
        </Modal>
      )}
      {panel === "options" && (
        <Modal open title="Files preferences" onClose={close}>
          <div className="files-form-stack">
            <label>
              When I open Files
              <Select
                aria-label="When I open Files"
                value={settings.start}
                onValueChange={(nextValue) => save({ start: nextValue as FilesSettings["start"] })}
              >
                <option value="overview">Home</option>
                <option value="workspace">{personal ? "My files" : workspace + " workspace"}</option>
                {!personal && <option value="private">Only me</option>}
                <option value="starred">Starred</option>
                <option value="shared">Shared with me</option>
                <option value="recent">Recent</option>
              </Select>
            </label>
            <label>
              List spacing
              <Select value={settings.density} onValueChange={(nextValue) => save({ density: nextValue as FilesSettings["density"] })}>
                <option value="compact">Compact</option>
                <option value="comfortable">Comfortable</option>
                <option value="spacious">Spacious</option>
              </Select>
            </label>
            <InlineAction className="files-link" type="button" onClick={() => show("appearance")}>
              View options
            </InlineAction>
            <CheckField checked={settings.suggestions} onChange={(e) => save({ suggestions: e.target.checked })} label={<>Show
              suggestions on Home</>} />
            <CheckField checked={settings.rail} onChange={(e) => save({ rail: e.target.checked })} label={<>Show locations on
              larger screens</>} />
            <InlineAction
              className="files-link"
              onClick={() => {
                void dismiss(null);
                close();
              }}
            >
              Restore hidden suggestions
            </InlineAction>
            {manager && (
              <InlineAction className="files-link" onClick={() => show("manageLabels")}>
                Manage workspace labels
              </InlineAction>
            )}
            <InlineAction
              className="files-link"
              onClick={() => {
                close();
                accountCopies(null);
              }}
            >
              Account copies
            </InlineAction>
            <InlineAction className="files-link" onClick={() => show("devices")}>
              Devices and transfers
            </InlineAction>
            {!personal && (
              <InlineAction className="files-link" onClick={() => show("teamRoles")}>
                Team library roles
              </InlineAction>
            )}
            <p>Saved for your account in {workspace}. Files uses the Admetos appearance setting.</p>
            <div className="files-form-footer">
              <Button variant="primary" onClick={close}>
                Done
              </Button>
            </div>
          </div>
        </Modal>
      )}
      {(group || panel === "addGroup") && <CollectionForm close={close} current={current} />}
      {panel === "preservation" && manager && !personal && (
        <Suspense fallback={<p role="status">Loading preservation…</p>}>
          <Preservation close={close} refresh={commands.refresh} />
        </Suspense>
      )}
      {panel === "devices" && (
        <Devices
          close={close}
          desktop={() => {
            close();
            showDesktop(null);
          }}
          refresh={commands.refresh}
        />
      )}
      {desktop !== undefined && (
        <Suspense fallback={<p role="status">Opening desktop connections…</p>}>
          <Desktop folder={desktop} close={() => showDesktop(undefined)} />
        </Suspense>
      )}
      {copySource !== undefined && (
        <Suspense fallback={<p role="status">Opening account copies…</p>}>
          <AccountCopies
            file={copySource}
            close={() => accountCopies(undefined)}
            refresh={commands.refresh}
            devices={() => {
              accountCopies(undefined);
              show("devices");
            }}
          />
        </Suspense>
      )}
      {syncRoot && (
        <Suspense fallback={<p role="status">Opening folder sync…</p>}>
          <FolderSync {...syncRoot} close={() => syncFolder(undefined)} refresh={commands.refresh} recover={commands.showRestore} />
        </Suspense>
      )}
      {panel === "teamRoles" && !personal && <TeamRoles close={close} refresh={commands.refresh} />}
      {panel === "classification" && manager && <ClassificationReview close={close} />}
      {panel === "manageLabels" && manager && <LabelForm close={close} />}
      {selection && <OrganizeSelection selection={selection} close={close} />}
    </>
  );
}

function CollectionForm({ close, current }: { close: () => void; current?: string }) {
  const { group, visit, reload } = useOrganizer();
  const [name, set] = useState(group?.name ?? "");
  const [remove, confirm] = useState(false);
  const [busy, wait] = useState(false);
  const [error, report] = useState("");
  const client = useClient();
  return (
    <Modal open title={remove ? "Delete collection?" : group ? "Edit collection" : "New collection"} onClose={close}>
      <form
        className="files-form-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy || (!remove && !name.trim())) return;
          wait(true);
          try {
            const result = await client.files({ op: "collection", id: group?.id, name: remove ? null : name.trim() });
            reload();
            close();
            if (remove && current === group?.id) visit({ overview: true, space: "workspace" });
            if (!group) visit({ collection: result.id, view: "collection" });
          } catch (err) {
            report(failed(err, "Saving the collection"));
            wait(false);
          }
        }}
      >
        {remove ? (
          <p>This removes your collection “{group?.name}”. All original files and folders stay where they are.</p>
        ) : (
          <>
            <label>
              Name
              <InputField type="text" autoFocus required maxLength={80} value={name} onChange={(e) => set(e.target.value)} />
            </label>
            <p>Only you can see this collection. Adding items here keeps their location and sharing permissions.</p>
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="files-form-footer">
          {group && !remove && (
            <Button type="button" variant="ghost" onClick={() => confirm(true)}>
              Delete collection
            </Button>
          )}
          <Button type="button" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" loading={busy} disabled={!remove && !name.trim()}>
            {remove ? "Delete" : group ? "Save" : "Create"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function LabelForm({ close }: { close: () => void }) {
  const { profile, reload, show } = useOrganizer();
  const [name, set] = useState(""),
    [values, choices] = useState("");
  const [remove, confirm] = useState("");
  const [error, report] = useState("");
  const client = useClient();
  return (
    <Modal open title="Workspace labels" onClose={close}>
      <form
        className="files-form-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await client.files({
              op: "defineLabel",
              name,
              choices: values
                .split("\n")
                .map((v) => v.trim())
                .filter(Boolean),
            });
            reload();
            set("");
            choices("");
            report("");
          } catch (err) {
            report(failed(err, "Creating a label"));
          }
        }}
      >
        <p>Everyone in this workspace can see the labels. Editors can apply one value per label to items they can edit.</p>
        <InlineAction type="button" className="files-link" onClick={() => show("classification")}>
          Review label requests
        </InlineAction>
        {profile.labels.map((label) => (
          <div className="files-label-line" key={label.id}>
            <div>
              <b>{label.name}</b>
              <p>{label.choices.join(", ")}</p>
            </div>
            {remove === label.id ? (
              <>
                <p>Remove this label from every item?</p>
                <Button type="button" onClick={() => confirm("")}>
                  Cancel
                </Button>
                <Button
                  type="button"
                  onClick={async () => {
                    try {
                      await client.files({ op: "deleteLabel", id: label.id });
                      reload();
                      confirm("");
                    } catch (err) {
                      report(failed(err, "Removing the label"));
                    }
                  }}
                >
                  Remove
                </Button>
              </>
            ) : (
              <Button type="button" onClick={() => confirm(label.id)}>
                Delete
              </Button>
            )}
          </div>
        ))}
        <label>
          Label name
          <InputField type="text" maxLength={60} placeholder="Status" required value={name} onChange={(e) => set(e.target.value)} />
        </label>
        <label>
          Allowed values, one per line
          <TextControl
            rows={4}
            required
            placeholder={"Draft\nIn review\nApproved"}
            value={values}
            onChange={(e) => choices(e.target.value)}
          />
        </label>
        {error && <p role="alert">{error}</p>}
        <div className="files-form-footer">
          <Button type="button" onClick={close}>
            Done
          </Button>
          <Button variant="primary" type="submit">
            Create label
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function OrganizeSelection({ selection, close }: { selection: Selection; close: () => void }) {
  const { items, action } = selection;
  const { profile, reload, commands } = useOrganizer();
  const collecting = action === "collect";
  const client = useClient();
  const [id, setId] = useState(collecting ? (profile.collections[0]?.id ?? "") : (profile.labels[0]?.id ?? ""));
  const [name, setName] = useState(""),
    [value, setValue] = useState("");
  const [busy, wait] = useState(false),
    [error, report] = useState("");
  const label = profile.labels.find((l) => l.id === id);
  return (
    <Modal open title={collecting ? "Add to collection" : "Apply label"} onClose={close}>
      <form
        className="files-form-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          wait(true);
          let completed = 0,
            skipped = 0;
          try {
            let target = id;
            if (collecting && !id) {
              target = (await client.files({ op: "collection", name })).id;
              setId(target);
              reload();
            }
            await forGroups(items, async (group) => {
              const ids = group.map((i) => i.id);
              if (collecting) await client.files({ op: "bookmark", location: target, ids });
              else skipped += (await client.files({ op: "label", id: target, ids, value: value || null })).skipped.length;
              completed += ids.length;
            });
            commands.setStatus({
              text:
                (collecting ? "Added to collection" : "Label updated") +
                " · " +
                (completed - skipped) +
                " item" +
                (completed - skipped === 1 ? "" : "s") +
                (skipped ? " · " + skipped + " skipped (no edit access)" : ""),
            });
            commands.refresh();
            reload();
            close();
          } catch (err) {
            report((completed ? completed + " processed. " : "") + failed(err, "Updating items"));
            wait(false);
            commands.refresh();
          }
        }}
      >
        <p>{items.length === 1 ? <b dir="auto">{items[0]?.name}</b> : items.length + " items"}</p>
        {collecting ? (
          <>
            <label>
              Collection
              <Select aria-label="Collection" value={id} onValueChange={(nextValue) => setId(nextValue)}>
                {profile.collections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
                <option value="">New collection…</option>
              </Select>
            </label>
            {!id && (
              <label>
                Collection name
                <InputField type="text" autoFocus required value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
              </label>
            )}
            <p>The originals stay in place. Your collections are personal.</p>
          </>
        ) : (
          <>
            <label>
              Label
              <Select
                aria-label="Label"
                value={id}
                onValueChange={(nextValue) => {
                  setId(nextValue);
                  setValue("");
                }}
              >
                {profile.labels.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </Select>
            </label>
            <label>
              Value
              <Select aria-label="Value" value={value} onValueChange={(nextValue) => setValue(nextValue)}>
                <option value="">Remove label</option>
                {label?.choices.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </Select>
            </label>
            <p>Everyone with access will see this change. View-only items will be skipped.</p>
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="files-form-footer">
          <Button type="button" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy}>
            {collecting ? "Add" : "Apply"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
