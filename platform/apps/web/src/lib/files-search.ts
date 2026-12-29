import type { FilesFilters } from "@admetos/contracts";

export const sharingPaths = {
  direct: "Shared directly",
  folder: "Through a folder",
  either: "Direct or through a folder",
} satisfies Record<NonNullable<FilesFilters["via"]>, string>;

export const taskLabels = {
  open: "Assigned to me",
  sent: "Assigned by me",
  done: "Completed for me",
  overdue: "Overdue for me",
} satisfies Record<NonNullable<FilesFilters["tasks"]>, string>;
export const types = {
  document: "Documents",
  sheet: "Spreadsheets",
  slides: "Presentations",
  pdf: "PDFs",
  image: "Images",
  video: "Videos",
  audio: "Audio",
  code: "Code",
  zip: "Archives",
  folder: "Folders",
  other: "Other files",
} satisfies Record<NonNullable<FilesFilters["type"]>, string>;
export const creators = {
  me: "Me",
  others: "Other members",
  agent: "Agents",
  app: "Apps",
  link: "Upload links",
} satisfies Record<NonNullable<FilesFilters["by"]>, string>;
export const locations = {
  workspace: "Workspace",
  private: "Only me",
  team: "Teams",
  apps: "Apps",
  shared: "Shared with me",
  trash: "Trash",
} satisfies Record<NonNullable<FilesFilters["in"]>, string>;

export function validDay(value: string) {
  if (!/^\d{4}-\d\d-\d\d$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(value);
}

/** One grammar for the search field, form, demo client and session Worker.
 * Unknown operators remain literal, including filenames containing a colon.
 * Quoting the entire phrase also searches for literal operator names. */
export function parseSearch(input: string, keepQuotes = false): { query: string; filters?: FilesFilters } {
  const text = input.trim().slice(0, 200);
  if (!keepQuotes && text.startsWith('"') && text.endsWith('"') && text.length > 1) return { query: text.slice(1, -1) };
  const filters: FilesFilters = {};
  const query = text.replace(/"[^"]*"|\S+/g, (word) => {
    const [op, value, ...rest] = word.toLowerCase().split(":");
    if (/^-[\p{L}\p{N}_.-]{1,64}$/u.test(word) && (filters.exclude?.length ?? 0) < 8) {
      (filters.exclude ??= []).push(word.slice(1));
      return "";
    }
    if (!value || rest.length) return word;
    const original = word.slice(word.indexOf(":") + 1);
    if ((op === "from" || op === "to" || op === "sharedby") && /^usr_[A-Za-z0-9]{1,64}$/.test(original)) {
      filters[op === "from" ? "creator" : op === "sharedby" ? "sharedBy" : "recipient"] = original;
      return "";
    }
    if (op === "via" && Object.hasOwn(sharingPaths, value)) {
      filters.via = value as FilesFilters["via"];
      return "";
    }
    if (op === "within" && /^fld_[A-Za-z0-9]{16,40}$/.test(original)) {
      filters.within = original;
      return "";
    }
    if (op === "task" && Object.hasOwn(taskLabels, value)) {
      filters.tasks = value as FilesFilters["tasks"];
      return "";
    }
    if (op === "label" && /^lbl_[A-Za-z0-9]{16,40}$/.test(original)) {
      filters.label = original;
      return "";
    }
    if (op === "option" && filters.label) {
      try {
        const decoded = decodeURIComponent(original);
        if (decoded.length > 0 && decoded.length <= 80) {
          filters.value = decoded;
          return "";
        }
      } catch {
        /* Preserve malformed codes as literal text. */
      }
      return word;
    }
    if (op === "product" && /^[a-zA-Z0-9_.-]{1,128}$/.test(original)) {
      filters.product = original;
      return "";
    }
    if (op === "modified" && /^(1|7|30|365)d$/.test(value)) {
      filters.modifiedDays = parseInt(value);
      return "";
    }
    if (op === "type" && Object.hasOwn(types, value)) filters.type = value as FilesFilters["type"];
    else if (op === "by" && Object.hasOwn(creators, value)) filters.by = value as FilesFilters["by"];
    else if (op === "in" && Object.hasOwn(locations, value)) filters.in = value as FilesFilters["in"];
    else if ((op === "after" || op === "before") && validDay(value)) filters[op] = value;
    else if (op === "ext" && /^[0-9a-z]{1,16}$/.test(value)) filters.extension = value;
    else if ((op === "min" || op === "max") && /^\d{1,4}(mib|mb)?$/.test(value) && parseInt(value) > 0)
      filters[op === "min" ? "minimumBytes" : "maximumBytes"] = parseInt(value) * 1048576;
    else if (op === "is" && value === "starred") filters.starred = true;
    else if (op === "match" && value === "name") filters.nameOnly = true;
    else return word;
    return "";
  });
  return Object.keys(filters).length ? { query: query.trim().replace(/\s+/g, " "), filters } : { query: text };
}

export function searchText(query: string, filters: FilesFilters) {
  const tokens = [query.trim()];
  for (const key of ["type", "by", "in", "after", "before"] as const) if (filters[key]) tokens.push(key + ":" + filters[key]);
  if (filters.tasks) tokens.push("task:" + filters.tasks);
  if (filters.label) {
    tokens.push("label:" + filters.label);
    if (filters.value) tokens.push("option:" + encodeURIComponent(filters.value));
  }
  if (filters.modifiedDays) tokens.push("modified:" + filters.modifiedDays + "d");
  if (filters.product) tokens.push("product:" + filters.product);
  if (filters.extension) tokens.push("ext:" + filters.extension.toLowerCase());
  if (filters.minimumBytes) tokens.push("min:" + filters.minimumBytes / 1048576 + "MiB");
  if (filters.maximumBytes) tokens.push("max:" + filters.maximumBytes / 1048576 + "MiB");
  if (filters.creator) tokens.push("from:" + filters.creator);
  if (filters.recipient) tokens.push("to:" + filters.recipient);
  if (filters.sharedBy) tokens.push("sharedby:" + filters.sharedBy);
  if (filters.via) tokens.push("via:" + filters.via);
  if (filters.within) tokens.push("within:" + filters.within);
  if (filters.exclude) tokens.push(...filters.exclude.map((word) => "-" + word));
  if (filters.nameOnly) tokens.push("match:name");
  if (filters.starred) tokens.push("is:starred");
  return tokens.filter(Boolean).join(" ");
}
