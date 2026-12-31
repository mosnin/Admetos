import { useState } from "react";
import type { FileLibraryRole, LibraryMemberRole } from "@admetos/contracts";
import { libraryRoles, libraryCapabilities } from "./team-rights";
import type { Member } from "../../client/types";
import { Button, Modal, Select } from "../../components/ui";
import { useClient, useResource } from "../../lib/data";
import { useShell } from "../../lib/shell-context";
import { failed } from "./actions/feedback";
import "./library-roles.css";

const names = {
  viewer: "Viewer",
  commenter: "Commenter",
  contributor: "Contributor",
  organizer: "Organizer",
  curator: "Curator",
  editor: "Editor",
  librarian: "Librarian",
  admin: "Workspace manager",
  none: "No team role",
};
const duties = [
  ["comment", "Comment", "Discuss files and resolve your threads"],
  ["add", "Add", "Upload, add folders and edit file contents"],
  ["arrange", "Organize", "Move and rename files or folders"],
  ["remove", "Remove", "Move items to Trash, restore and delete them"],
  ["share", "Share", "Manage internal grants where sharing is allowed"],
  ["manage", "Manage", "Control resharing, locks and version reviews"],
] as const;
function RoleComparison({ highlight }: { highlight?: string }) {
  return (
    <div className="files-role-matrix" role="region" tabIndex={0} aria-label="Compare library roles">
      <table>
        <thead>
          <tr>
            <th scope="col">Role</th>
            {duties.map(([key, title]) => (
              <th scope="col" key={key}>
                {title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {libraryRoles.map((role) => {
            const caps = libraryCapabilities(role);
            return (
              <tr key={role} data-selected={highlight === role}>
                <th scope="row">{names[role]}</th>
                {duties.map(([key]) => (
                  <td key={key} data-yes={caps[key]}>
                    <span aria-hidden>{caps[key] ? "✓" : "–"}</span>
                    <span className="sr-only">{caps[key] ? "Allowed" : "Unavailable"}</span>
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
      <dl>
        {libraryRoles.map((role, i) => (
          <div key={role} data-selected={role === highlight}>
            <dt>{names[role]}</dt>
            <dd>{i === 0 ? "View and open files" : duties[i - 1]?.[2]}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
type Change = { before: LibraryMemberRole; next: FileLibraryRole; name: string };
function Members({ team, people, refresh }: { team: string; people: Member[]; refresh: () => void }) {
  const client = useClient();
  const [offset, page] = useState(0),
    [draft, set] = useState<Change>(),
    [error, say] = useState(""),
    [busy, wait] = useState(false),
    [status, tell] = useState("");
  const roster = useResource("files:roles:" + team + ":" + offset, (c) => c.files({ op: "libraryRoles", team, offset }), "fresh");
  const roles = roster.error ? undefined : roster.data;
  const role = draft?.next;
  const next = roles?.next;
  const save = async ({ before, next, name }: Change) => {
    if (busy) return;
    wait(true);
    say("");
    tell("");
    try {
      await client.files({ op: "setLibraryRole", team, ...before, role: next });
      set(undefined);
      roster.reload();
      refresh();
      tell(name + " is now a " + names[next].toLowerCase() + ".");
    } catch (e) {
      say(failed(e, "Changing the library role") + " Refresh the roster before trying again.");
      roster.reload();
      set(undefined);
    } finally {
      wait(false);
    }
  };
  return (
    <>
      {roles?.manager ? (
        <p>
          New members start as editors. A role applies to this team’s library, including its nested folders. It limits existing direct grants
          while the member belongs to the team.
        </p>
      ) : roles ? (
        <p>
          Your role · <b>{names[roles.mine]}</b>
        </p>
      ) : null}
      {roster.error ? (
        <p role="alert">Couldn’t load a current library roster. Check that Accounts has synced this team.</p>
      ) : !roles ? (
        <p role="status">Checking roles…</p>
      ) : null}
      {roles?.manager && (
        <>
          <div className="files-role-members">
            {roles.items.length === 0 && <p>No active members on this page.</p>}
            {roles.items.map((row) => {
              const person = people.find((p) => p.id === row.user && !p.invited);
              const isManager = person && person.role !== "member";
              const current = draft?.before.user === row.user;
              return (
                <div key={row.user}>
                  <div>
                    <b>{person?.name ?? "Member unavailable"}</b>
                    <p>{person?.email}</p>
                  </div>
                  {isManager ? (
                    <span>Workspace manager</span>
                  ) : (
                    <Select
                      disabled={!person || busy || (!!draft && !current)}
                      aria-label={"Role for " + person?.name}
                      value={current ? role : row.role}
                      onValueChange={(nextValue) => {
                        const next = libraryRoles.find((r) => r === nextValue);
                        if (!next) return;
                        say("");
                        tell("");
                        set(next === row.role ? undefined : { before: row, next, name: person!.name });
                      }}
                    >
                      {libraryRoles.map((r) => (
                        <option key={r} value={r}>
                          {names[r]}
                        </option>
                      ))}
                    </Select>
                  )}
                </div>
              );
            })}
          </div>
          {offset || next !== undefined ? (
            <div className="files-role-controls">
              {offset > 0 && (
                <Button size="sm" disabled={busy || !!draft} onClick={() => page(offset - 50)}>
                  Previous
                </Button>
              )}
              {next !== undefined && (
                <Button disabled={busy || !!draft} size="sm" onClick={() => page(next)}>
                  Next
                </Button>
              )}
            </div>
          ) : null}
        </>
      )}
      {draft && (
        <div className="files-role-change">
          <b>
            {draft.name} · {names[draft.before.role]} → {names[draft.next]}
          </b>
          <ul>
            {duties
              .filter(([key]) => libraryCapabilities(draft.next)[key] !== libraryCapabilities(draft.before.role)[key])
              .map(([key, , description]) => (
                <li key={key}>
                  {libraryCapabilities(draft.next)[key] ? "Gains" : "Loses"} · {description}
                </li>
              ))}
          </ul>
          <p>Changes apply on the next access check. Existing grants to other people and copies they already have remain.</p>
          <div className="files-role-controls">
            <Button size="sm" disabled={busy} onClick={() => set(undefined)}>
              Cancel
            </Button>
            <Button variant="primary" size="sm" loading={busy} onClick={() => void save(draft)}>
              Save role
            </Button>
          </div>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {status && <p role="status">{status}</p>}
      <RoleComparison highlight={role ?? roles?.mine} />
      <p>
        All roles can view. Only workspace managers can change team roles or create external invitations and public links for this library.
        Sharing rules and file restrictions still apply.
      </p>
      <Button
        size="sm"
        disabled={busy}
        onClick={() => {
          set(undefined);
          roster.reload();
        }}
      >
        Refresh roles
      </Button>
    </>
  );
}
export function TeamRoles({ initial, close, refresh }: { initial?: string; close: () => void; refresh: () => void }) {
  const { viewer } = useShell();
  const directory = useResource("members", (c) => c.members(), "fresh");
  const [selected, pick] = useState(initial ?? "");
  const members = directory.data?.members ?? [];
  const mine = members.find((m) => m.id === viewer?.person.id)?.teams ?? [];
  const teams = (directory.data?.teams ?? []).filter((t) => viewer?.workspace.role !== "member" || mine.includes(t.id));
  const team = teams.find((t) => t.id === selected)?.id ?? teams[0]?.id;
  return (
    <Modal
      open
      wide
      title="Team library roles"
      onClose={close}
      footer={
        <Button variant="primary" onClick={close}>
          Done
        </Button>
      }
    >
      <div className="files-form-stack files-role-panel">
        {directory.error ? (
          <p role="alert">Couldn’t load the team directory.</p>
        ) : !directory.data ? (
          <p role="status">Checking teams…</p>
        ) : !team ? (
          <p>No teams are available for this account.</p>
        ) : (
          <>
            <label>
              Team library
              <Select value={team} onValueChange={(nextValue) => pick(nextValue)}>
                {teams.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </Select>
            </label>
            <Members key={team} team={team} people={members} refresh={refresh} />
          </>
        )}
      </div>
    </Modal>
  );
}
