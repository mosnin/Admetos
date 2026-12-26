import type { FilesFilters } from "@admetos/contracts";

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
} satisfies Record<NonNullable<FilesFilters["in"]>, string>;

export function validDay(value: string) {
  if (!/^\d{4}-\d\d-\d\d$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(value);
}

/** One grammar for the search field, form, demo client and session Worker.
 * Unknown operators remain literal, including filenames containing a colon.
 * Quoting the entire phrase also searches for literal operator names. */
export function parseSearch(input: string): { query: string; filters?: FilesFilters } {
  const text = input.trim().slice(0, 200);
  if (text.startsWith('"') && text.endsWith('"') && text.length > 1) return { query: text.slice(1, -1) };
  const filters: FilesFilters = {};
  const query = text.replace(/\S+/g, (word) => {
    const [op, value, ...rest] = word.toLowerCase().split(":");
    if (!value || rest.length) return word;
    if (op === "type" && Object.hasOwn(types, value)) filters.type = value as FilesFilters["type"];
    else if (op === "by" && Object.hasOwn(creators, value)) filters.by = value as FilesFilters["by"];
    else if (op === "in" && Object.hasOwn(locations, value)) filters.in = value as FilesFilters["in"];
    else if ((op === "after" || op === "before") && validDay(value)) filters[op] = value;
    else if (op === "ext" && /^[0-9a-z]{1,16}$/.test(value)) filters.extension = value;
    else if (op === "min" && /^\d{1,4}(mib|mb)?$/.test(value) && parseInt(value) > 0) filters.minimumBytes = parseInt(value) * 1048576;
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
  if (filters.extension) tokens.push("ext:" + filters.extension.toLowerCase());
  if (filters.minimumBytes) tokens.push("min:" + filters.minimumBytes / 1048576 + "MiB");
  if (filters.nameOnly) tokens.push("match:name");
  if (filters.starred) tokens.push("is:starred");
  return tokens.filter(Boolean).join(" ");
}
