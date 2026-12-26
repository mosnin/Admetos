import { useState } from "react";
import type { FilesFilters } from "@admetos/contracts";
import { Button, Modal, inputCls } from "../../components/ui";
import { creators, locations, parseSearch, searchText, types, validDay } from "../../lib/files-search";
import { useShell } from "../../shell";

interface SearchProps {
  value: string;
  apply: (text: string) => void;
  close: () => void;
}
export function AdvancedSearch({ value, apply, close }: SearchProps) {
  const { viewer } = useShell();
  const personal = viewer?.workspace.personal;
  const initial = parseSearch(value);
  const [words, setWords] = useState(initial.query);
  const [filters, set] = useState<FilesFilters>(initial.filters ?? {});
  const [min, setMin] = useState(filters.minimumBytes ? String(filters.minimumBytes / 1048576) : "");
  const next = searchText(words, { ...filters, minimumBytes: Number(min) * 1048576 });
  const error =
    next.length > 200
      ? "Use a shorter search. The limit is 200 characters."
      : filters.extension && !/^[a-z0-9]{1,16}$/i.test(filters.extension)
        ? "Enter an extension like csv or docx."
        : min && !/^[1-9]\d{0,3}$/.test(min)
          ? "Enter a whole number from 1 to 9,999 MiB."
          : (filters.after && !validDay(filters.after)) || (filters.before && !validDay(filters.before))
            ? "Enter valid dates."
            : filters.after && filters.before && filters.after > filters.before
              ? "Choose an end date on or after the start date."
              : "";
  const choice = (key: "type" | "in" | "by", label: string, options: Record<string, string>) => (
    <label>
      {label}
      <select className={inputCls} value={filters[key] ?? ""} onChange={(e) => set({ ...filters, [key]: e.target.value || undefined })}>
        <option value="">Any</option>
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
        {choice("in", "Location", personal ? { workspace: "My files", apps: "Apps", shared: "Shared with me" } : locations)}
        {choice("by", "Added by", personal ? { me: "Me", agent: "Agents", app: "Apps", link: "Upload links" } : creators)}
        <label>
          Modified from
          <input type="date" className={inputCls} value={filters.after ?? ""} onChange={(e) => set({ ...filters, after: e.target.value })} />
        </label>
        <label>
          Through
          <input type="date" className={inputCls} value={filters.before ?? ""} onChange={(e) => set({ ...filters, before: e.target.value })} />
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
        <div className="files-advanced-checks">
          <label>
            <input type="checkbox" checked={!!filters.nameOnly} onChange={(e) => set({ ...filters, nameOnly: e.target.checked })} />
            Names only
          </label>
          <label>
            <input type="checkbox" checked={!!filters.starred} onChange={(e) => set({ ...filters, starred: e.target.checked })} />
            Starred only
          </label>
        </div>
        <p className="files-wide text-muted-foreground">Search all files you can access in this workspace. Dates use UTC.</p>
        {error && (
          <p className="files-wide text-destructive" role="alert">
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}
