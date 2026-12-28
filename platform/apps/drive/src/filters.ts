import type { FilesFilters } from "@admetos/contracts";
import { ftsQuery } from "./search.js";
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
  if (filters.label) {
    if (!/^lbl_[A-Za-z0-9]{16,40}$/.test(filters.label)) throw new DriveError("invalid", "Invalid label");
    clauses.push(
      "n.id IN (SELECT target_id FROM file_assignment WHERE org_id=?1 AND label_id=" +
        bind(filters.label) +
        (filters.value ? " AND value=" + bind(filters.value) : "") +
        ")",
    );
  }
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
  if (filters.creator) clauses.push("n.created_by_type='user' AND n.created_by=" + bind(filters.creator));
  if (filters.recipient)
    clauses.push(
      "n.id IN (SELECT target_id FROM share WHERE org_id=?1 AND grantee_kind='person' AND (expires_at IS NULL OR expires_at>?3) AND grantee_id=" +
        bind(filters.recipient) +
        ") AND (n.created_by=?2 OR ?4)",
    );
  if (filters.product)
    clauses.push(filters.product === "drive" ? "n.space_kind<>'app'" : "n.space_kind='app' AND n.space_ref=" + bind(filters.product));
  if (filters.modifiedSince != null) clauses.push("n.modified >= " + bind(filters.modifiedSince));
  if (filters.maximumBytes != null) {
    if (!Number.isSafeInteger(filters.maximumBytes) || filters.maximumBytes < 0) throw new DriveError("invalid", "Invalid size");
    clauses.push("n.bytes <= " + bind(filters.maximumBytes));
  }
  if (filters.within)
    clauses.push(`n.parent IN (WITH RECURSIVE branch(id) AS (
    SELECT id FROM folder WHERE org_id=?1 AND id=${bind(filters.within)} AND trashed_at IS NULL
    UNION SELECT f.id FROM folder f JOIN branch b ON f.parent_id=b.id WHERE f.org_id=?1 AND f.trashed_at IS NULL
  ) SELECT id FROM branch)`);
  for (const term of filters.exclude?.slice(0, 8) ?? []) {
    const q = ftsQuery(term);
    clauses.push("instr(lower(n.name),lower(" + bind(term) + "))=0");
    if (q && !filters.nameOnly) clauses.push("n.id NOT IN (SELECT file_id FROM file_text WHERE org_id=?1 AND file_text MATCH " + bind(q) + ")");
  }
  const type = filters.type;
  if (type === "folder") clauses.push("n.bytes IS NULL");
  else if (type === "other") clauses.push(kindSql + " = 'other'");
  else if (type) {
    if (!Object.hasOwn(extensions, type)) throw new DriveError("invalid", "Invalid file type");
    clauses.push("n.bytes IS NOT NULL AND (" + testKind(type) + ")");
  }
  return clauses.map((clause) => " AND (" + clause + ")").join("");
}

function testKind(kind: keyof typeof extensions) {
  const endings = extensions[kind]
    .split(" ")
    .map((ext) => "n.name LIKE '%." + ext + "'")
    .join(" OR ");
  return endings + " OR " + detected[kind];
}
export const kindSql =
  "CASE WHEN n.bytes IS NULL THEN 'folder' " +
  (Object.keys(extensions) as (keyof typeof extensions)[]).map((k) => "WHEN " + testKind(k) + " THEN '" + k + "'").join(" ") +
  " ELSE 'other' END";
