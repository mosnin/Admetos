import { useState } from "react";
import type { FilesFilters } from "@admetos/contracts";
import { Button, Modal, inputCls } from "../../components/ui";
import { creators, locations, parseSearch, searchText, sharingPaths, taskLabels, types, validDay } from "../../lib/files-search";
import { useResource } from "../../lib/data";
import { useOrganizer } from "./organization";
import { useShell } from "../../shell";

interface SearchProps {
  value: string;
  apply: (text: string) => void;
  close: () => void;
}
export function AdvancedSearch({ value, apply, close }: SearchProps) {
  const { viewer } = useShell();
  const personal = viewer?.workspace.personal;
  const people = useMembers();
  const names = memberNames(people);
  const { assignments, profile } = useOrganizer();
  const initial = parseSearch(value, true);
  const [words, setWords] = useState(initial.query);
  const [filters, set] = useState<FilesFilters>(initial.filters ?? {});
  const trash = filters.in === "trash";
  const [min, setMin] = useState(filters.minimumBytes ? String(filters.minimumBytes / 1048576) : "");
  const [max, setMax] = useState(filters.maximumBytes ? String(filters.maximumBytes / 1048576) : "");
  const [except, setExcept] = useState(filters.exclude?.join(" ") ?? "");
  const excluded = except.trim().split(/\s+/).filter(Boolean);
  const next = searchText(words, {
    ...filters,
    minimumBytes: Number(min) * 1048576,
    maximumBytes: Number(max) * 1048576,
    exclude: excluded,
  });
  const error =
    next.length > 200
      ? "Use a shorter search. The limit is 200 characters."
      : (max && !/^[1-9]\d{0,3}$/.test(max)) || (min && max && Number(min) > Number(max))
        ? "Choose a maximum between the minimum and 9,999 MiB."
        : excluded.length > 8 || excluded.some((w) => !/^[\p{L}\p{N}_.-]{1,64}$/u.test(w))
          ? "Exclude up to eight single words."
          : filters.extension && !/^[a-z0-9]{1,16}$/i.test(filters.extension)
            ? "Enter an extension like csv or docx."
            : min && !/^[1-9]\d{0,3}$/.test(min)
              ? "Enter a whole number from 1 to 9,999 MiB."
              : (filters.after && !validDay(filters.after)) || (filters.before && !validDay(filters.before))
                ? "Enter valid dates."
                : filters.after && filters.before && filters.after > filters.before
                  ? "Choose an end date on or after the start date."
                  : "";
  const choice = (
    key: "type" | "in" | "by" | "creator" | "recipient" | "sharedBy" | "via" | "tasks" | "label" | "value",
    label: string,
    options: Record<string, string>,
    blank = "Any",
  ) => (
    <label>
      {label}
      <select
        className={inputCls}
        value={filters[key] ?? ""}
        onChange={(e) =>
          set({
            ...filters,
            ...(key === "in" && e.target.value === "trash" ? { sharedBy: undefined, recipient: undefined, via: undefined } : {}),
            ...(key === "creator"
              ? { by: undefined }
              : key === "by"
                ? { creator: undefined }
                : key === "label"
                  ? { value: undefined }
                  : {}),
            [key]: e.target.value || undefined,
          })
        }
      >
        <option value="">{blank}</option>
        {Object.entries(options).map(([value, title]) => (
          <option key={value} value={value}>
            {title}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <Modal
      open
      title="Advanced search"
      onClose={close}
      footer={
        <>
          <Button
            variant="ghost"
            onClick={() => {
              set({});
              setWords("");
              setMin("");
              setMax("");
              setExcept("");
            }}
          >
            Reset
          </Button>
          <Button onClick={close}>Cancel</Button>
          <Button variant="primary" type="submit" form="files-advanced" disabled={!!error}>
            {next ? "Search" : "Clear search"}
          </Button>
        </>
      }
    >
      <form
        id="files-advanced"
        className="files-advanced"
        onSubmit={(e) => {
          e.preventDefault();
          if (!error) apply(next);
        }}
      >
        <label className="files-wide">
          Words or file name
          <input autoFocus value={words} className={inputCls} maxLength={200} onChange={(e) => setWords(e.target.value)} />
        </label>
        {choice("type", "File type", types)}
        {profile.labels.length > 0 && choice("label", "Workspace label", Object.fromEntries(profile.labels.map((l) => [l.id, l.name])))}
        {filters.label &&
          choice(
            "value",
            "Label value",
            Object.fromEntries((profile.labels.find((l) => l.id === filters.label)?.choices ?? []).map((v) => [v, v])),
          )}
        {(assignments.count > 0 || filters.tasks) && choice("tasks", "File assignments", taskLabels)}
        <label>
          Extension
          <input
            placeholder="e.g. csv"
            className={inputCls}
            value={filters.extension ?? ""}
            maxLength={16}
            onChange={(e) => set({ ...filters, extension: e.target.value.replace(/^\./, "") })}
          />
        </label>
        {choice("in", "Location", personal ? { workspace: "My files", apps: "Apps", shared: "Shared with me", trash: "Trash" } : locations)}
        {choice("by", "Added by", personal ? { me: "Me", agent: "Agents", app: "Apps", link: "Upload links" } : creators)}
        {people.length > 0 && choice("creator", "Specific creator", names)}
        {!trash && people.length > 0 && (
          <details
            className="files-wide files-search-sharing"
            open={!!(initial.filters?.sharedBy || initial.filters?.recipient || initial.filters?.via)}
          >
            <summary>Sharing</summary>
            <div>
              {choice("sharedBy", "Shared by", names)}
              {choice("recipient", "Shared with", names, "Me, including my teams")}
              {choice(
                "via",
                "Sharing path",
                sharingPaths,
                filters.recipient ? "Default · direct" : filters.sharedBy ? "Default · either" : "Any file",
              )}
              <p>
                {filters.recipient
                  ? "Find active shares with this person by name. You must be able to edit the shared file or folder to look up another recipient."
                  : "Choose a sender or path to find active shares with you, your teams or your workspace."}
              </p>
            </div>
          </details>
        )}
        <label>
          {trash ? "Trashed from" : "Modified from"}
          <input
            type="date"
            className={inputCls}
            value={filters.after ?? ""}
            onChange={(e) => set({ ...filters, after: e.target.value })}
          />
        </label>
        <label>
          Through
          <input
            type="date"
            className={inputCls}
            value={filters.before ?? ""}
            onChange={(e) => set({ ...filters, before: e.target.value })}
          />
        </label>
        <label>
          Minimum size (MiB)
          <input
            inputMode="numeric"
            className={inputCls}
            value={min}
            maxLength={4}
            placeholder="Any size"
            onChange={(e) => setMin(e.target.value)}
          />
        </label>
        <label>
          Maximum size (MiB)
          <input
            inputMode="numeric"
            className={inputCls}
            value={max}
            maxLength={4}
            placeholder="Any size"
            onChange={(e) => setMax(e.target.value)}
          />
        </label>
        <label className="files-wide">
          Exclude words
          <input className={inputCls} value={except} placeholder="draft obsolete" onChange={(e) => setExcept(e.target.value)} />
        </label>
        <div className="files-advanced-checks">
          <label>
            <input
              type="checkbox"
              disabled={trash}
              checked={trash || !!filters.nameOnly}
              onChange={(e) => set({ ...filters, nameOnly: e.target.checked })}
            />
            Names only
          </label>
          <label>
            <input type="checkbox" checked={!!filters.starred} onChange={(e) => set({ ...filters, starred: e.target.checked })} />
            Starred only
          </label>
        </div>
        <p className="files-wide text-muted-foreground">
          {trash
            ? "Search deleted names by the date they were trashed. Sharing filters only apply to active files."
            : filters.within
              ? "Search this folder and its subfolders."
              : "Search all files you can access in this workspace."}{" "}
          Dates use UTC. Try <code>{trash ? 'in:trash "project plan" -draft' : '"project plan" -draft'}</code> to find an exact phrase and
          exclude a word.
          {!trash && " To search by path, enter a folder followed by / and the file name."}
        </p>
        {error && (
          <p className="files-wide text-destructive" role="alert">
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}

export function useMembers() {
  const { viewer } = useShell();
  const solo = viewer?.workspace.personal;
  const r = useResource(solo ? "members:none" : "members", (c) => (solo ? Promise.resolve({ members: [], teams: [] }) : c.members()));
  return r.data?.members.filter((m) => m.id.startsWith("usr_")) ?? [];
}

export function memberNames(people: { id: string; name: string | null; email: string }[]) {
  const seen = new Set<string>(),
    duplicate = new Set<string>();
  for (const { name } of people) {
    if (!name) continue;
    if (seen.has(name)) duplicate.add(name);
    seen.add(name);
  }
  return Object.fromEntries(people.map(({ id, name, email }) => [id, !name ? email : duplicate.has(name) ? name + " · " + email : name]));
}

export function QueryChips({ value, apply }: { value: string; apply: (q: string) => void }) {
  const people = useMembers();
  const { query, filters: f = {} } = parseSearch(value, true);
  const folder = useResource("search-scope:" + (f.within ?? ""), async (c) =>
    f.within ? ((await c.drive({ folder: f.within })).folder?.name ?? "") : "",
  );
  const { profile } = useOrganizer();
  const names = memberNames(people);
  const person = (id: string) => names[id] ?? "Member";
  const labels: Partial<Record<keyof FilesFilters, string>> = {
    type: f.type && types[f.type],
    tasks: f.tasks && taskLabels[f.tasks],
    in: f.in && locations[f.in],
    by: f.by && "By " + creators[f.by],
    within: f.within && "In " + (folder.data || "this folder") + " and subfolders",
    creator: f.creator && "By " + person(f.creator),
    recipient: f.recipient && (f.via ? "Shared with " : "Shared directly with ") + person(f.recipient),
    sharedBy: f.sharedBy && (f.recipient ? "Shared by " : "Shared with me by ") + person(f.sharedBy),
    via: f.via && sharingPaths[f.via],
    starred: f.starred ? "Starred" : "",
    nameOnly: f.nameOnly ? "Names only" : "",
    minimumBytes: f.minimumBytes ? "At least " + f.minimumBytes / 1048576 + " MiB" : "",
    maximumBytes: f.maximumBytes ? "Up to " + f.maximumBytes / 1048576 + " MiB" : "",
    extension: f.extension && "." + f.extension,
    after: f.after && "From " + f.after,
    before: f.before && "Through " + f.before,
    label: f.label && (profile.labels.find((l) => l.id === f.label)?.name || "Label") + (f.value ? " · " + f.value : ""),
    product: f.product && "Product · " + f.product,
    modifiedDays: f.modifiedDays ? (f.modifiedDays === 1 ? "Last day" : "Last " + f.modifiedDays + " days") : "",
  };
  const keys = Object.keys(f) as (keyof FilesFilters)[];
  if (!keys.length) return null;
  return (
    <div className="files-query-chips" aria-label="Active search filters">
      {keys
        .filter((k) => !!labels[k])
        .map((k) => (
          <button key={k} aria-label={"Remove " + labels[k]} onClick={() => apply(searchText(query, { ...f, [k]: undefined }))}>
            {labels[k]} <span aria-hidden>×</span>
          </button>
        ))}
      {f.exclude?.map((word, i) => (
        <button
          key={"exclude" + i}
          aria-label={"Remove exclusion " + word}
          onClick={() => apply(searchText(query, { ...f, exclude: f.exclude?.filter((_, n) => i !== n) }))}
        >
          Without {word} <span aria-hidden>×</span>
        </button>
      ))}
      {f.within && (
        <button className="files-link" onClick={() => apply(searchText(query, { ...f, within: undefined }))}>
          Search whole workspace
        </button>
      )}
      <button className="files-link" onClick={() => apply(query)}>
        Clear filters
      </button>
    </div>
  );
}
