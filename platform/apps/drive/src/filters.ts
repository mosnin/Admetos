import type { FilesFilters } from "@admetos/contracts";
import { DriveError } from "./drive.js";

// The only patterns that enter SQL are constants from this table. Filter
// values, including extensions chosen by the user, always use bindings.
const extensions = {
  document: "md markdown mdx txt text readme doc docx docm dotx pages rtf odt epub srt vtt",
  sheet: "xls xlsx xlsm xltx csv tsv ods",
  slides: "ppt pptm pptx odp key",
  pdf: "pdf",
  image: "png jpeg jpg webp gif avif bmp ico heic heif tif tiff",
  video: "mp4 webm mov avi m4v mkv ogv",
  audio: "mp3 wav m4a aac opus ogg flac weba",
  code: "svg js cjs mjs jsx ts tsx mts cts py pyw java php sh zsh fish rb swift scala r rs go c cc cpp h hpp cs json jsonl ndjson yaml yml sql toml xml css scss less sass html htm vue svelte astro kt kts dart lua pl ex exs erl hs groovy bash graphql gql proto log ini env conf properties tex clj ps1 ipynb diff patch",
  zip: "zip rar bz2 7z tar gz tgz xz",
};
const detected = {
  document: "n.media_type IN ('text/markdown','application/msword') OR (n.media_type='text/plain' AND instr(n.name,'.')=0)",
  sheet: "n.media_type IN ('text/csv','text/tab-separated-values') OR n.media_type LIKE '%spreadsheet%'",
  slides: "n.media_type LIKE '%presentation%'",
  pdf: "n.media_type='application/pdf'",
  image: "n.media_type LIKE 'image/%' AND n.media_type<>'image/svg+xml'",
  video: "n.media_type LIKE 'video/%'",
  audio: "n.media_type LIKE 'audio/%'",
  code: "n.media_type IN ('image/svg+xml','application/json','text/html','text/javascript') OR lower(n.name) IN ('makefile','gemfile','dockerfile')",
  // Several document formats are ZIP containers. Prefer their extensions.
  zip: "n.media_type='application/zip' AND instr(n.name,'.')=0",
};

export function searchConditions(filters: FilesFilters, bindings: (string | number)[]) {
  const bind = (value: string | number) => "?" + bindings.push(value);
  const clauses: string[] = [];
  const day = (value: string) => {
    const epoch = Date.parse(value);
    if (!Number.isFinite(epoch) || new Date(epoch).toISOString().slice(0, 10) !== value) throw new DriveError("invalid", "Invalid date");
    return epoch;
  };
  if (filters.starred) clauses.push("pref.starred_at IS NOT NULL");
  if (filters.after) clauses.push("n.modified >= " + bind(day(filters.after)));
  if (filters.before) clauses.push("n.modified < " + bind(day(filters.before) + 86400000));
  if (filters.minimumBytes != null) {
    if (!Number.isSafeInteger(filters.minimumBytes) || filters.minimumBytes < 0) throw new DriveError("invalid", "Invalid size");
    clauses.push("n.bytes >= " + bind(filters.minimumBytes));
  }
  if (filters.extension) {
    if (!/^[a-z0-9]{1,16}$/i.test(filters.extension)) throw new DriveError("invalid", "Invalid extension");
    clauses.push("n.bytes IS NOT NULL AND n.name LIKE " + bind("%." + filters.extension));
  }
  if (filters.by === "me") clauses.push("n.created_by_type='user' AND n.created_by=?2");
  else if (filters.by === "others") clauses.push("n.created_by_type='user' AND n.created_by<>?2");
  else if (filters.by) clauses.push("n.created_by_type=" + bind(filters.by));
  if (filters.in === "shared") clauses.push("n.id IN (SELECT id FROM direct) OR n.parent IN (SELECT id FROM inherited)");
  else if (filters.in === "private") clauses.push("n.space_kind='private' AND n.space_ref=?2");
  else if (filters.in) clauses.push("n.space_kind=" + bind(filters.in === "apps" ? "app" : filters.in));
  const type = filters.type;
  if (type === "folder") clauses.push("n.bytes IS NULL");
  else if (type) {
    if (!Object.hasOwn(extensions, type)) throw new DriveError("invalid", "Invalid file type");
    const match = extensions[type]
      .split(" ")
      .map((ext) => "n.name LIKE '%." + ext + "'")
      .join(" OR ");
    clauses.push("n.bytes IS NOT NULL AND (" + match + " OR " + detected[type] + ")");
  }
  return clauses.map((clause) => " AND (" + clause + ")").join("");
}
