import type { FilesFilters } from "@admetos/contracts";
import { textHits } from "./text-sections.js";
import { ftsQuery } from "./search.js";
import { DriveError } from "./core/context.js";
import { currentGrant } from "./page-access.js";

// When looking up somebody else's grants, the *origin* of the grant must
// be open for editing. An editor of just a child may not enumerate people
// on an otherwise private parent. Keep this in the candidate query so
// counts, spelling suggestions and bulk selection have identical visibility.
const sourceEditor = `WITH RECURSIVE editors(id) AS (
   SELECT s.target_id FROM share s WHERE ${currentGrant} AND s.role='editor'
   UNION SELECT f.id FROM folder f JOIN editors e ON f.parent_id=e.id WHERE f.org_id=?1 AND f.trashed_at IS NULL
 )
 SELECT a.id FROM eligible a
 LEFT JOIN team st ON a.space_kind='team' AND st.org_id=?1 AND st.team_id=a.space_ref
 LEFT JOIN team_member sm ON sm.org_id=st.org_id AND sm.team_id=st.team_id AND sm.user_id=?2
 WHERE st.deleted_at IS NULL AND (?4 OR sm.library_role IS NULL OR sm.library_role IN ('editor','librarian'))
 AND (a.space_kind='workspace' OR (a.space_kind='app' AND ?4)
 OR (a.space_kind='private' AND (a.space_ref=?2 OR (?4 AND a.space_ref IN (SELECT user_id FROM departed WHERE org_id=?1))))
 OR (a.space_kind='team' AND st.team_id IS NOT NULL AND (?4 OR sm.library_role IN ('editor','librarian')))
 OR a.id IN (SELECT id FROM editors) OR a.parent IN (SELECT id FROM editors))`;

function shareFilter(filters: FilesFilters, bind: (v: string) => string) {
  const { recipient, sharedBy, via = recipient ? "direct" : "either" } = filters;
  for (const actor of [recipient, sharedBy]) {
    if (actor !== undefined && !/^usr_[a-zA-Z0-9]{1,64}$/.test(actor)) throw new DriveError("invalid", "Invalid member");
  }
  if (!["direct", "folder", "either"].includes(via)) throw new DriveError("invalid", "Invalid sharing path");
  // Apply both identities to the same row. Two unrelated shares on an
  // item must never produce a false attribution.
  const audience = recipient
    ? `s.org_id=?1 AND s.grantee_kind='person' AND s.grantee_id=${bind(recipient)}
       AND (s.expires_at IS NULL OR s.expires_at>?3)
       AND NOT EXISTS (SELECT 1 FROM departed d WHERE d.org_id=?1 AND d.user_id=s.grantee_id)
       AND (s.grantee_id=?2 OR s.target_id IN (${sourceEditor}))`
    : currentGrant;
  const grants = `SELECT s.target_id FROM share s WHERE ${audience}${sharedBy ? " AND s.created_by_type='user' AND s.created_by=" + bind(sharedBy) : ""}`;
  if (via === "direct") return `n.id IN (${grants})`;
  const inherited = `n.parent IN (WITH RECURSIVE roots(id) AS (
    ${grants}
    UNION SELECT f.id FROM folder f JOIN roots r ON f.parent_id=r.id WHERE f.org_id=?1 AND f.trashed_at IS NULL
  ) SELECT id FROM roots)`;
  return via === "folder" ? inherited : `n.id IN (${grants}) OR ${inherited}`;
}

// The only patterns that enter SQL are constants from this table. Filter
// values, including extensions chosen by the user, always use bindings.
const extensions = {
  document: "md markdown mdx txt text readme doc docx docm dotx pages rtf odt epub eml srt vtt",
  sheet: "xls xlsx xlsm xltx csv tsv ods numbers",
  slides: "ppt pptm pptx odp key",
  pdf: "pdf",
  image: "png jpeg jpg webp gif avif bmp ico heic heif tif tiff psd",
  video: "mp4 webm mov avi m4v mkv ogv",
  audio: "mp3 wav m4a aac opus ogg flac weba",
  code: "svg js cjs mjs jsx ts tsx mts cts py pyw java php sh zsh fish rb swift scala r rs go c cc cpp h hpp cs json jsonl ndjson yaml yml sql toml xml css scss less sass html htm vue svelte astro kt kts dart lua pl ex exs erl hs groovy bash graphql gql proto log ini env conf properties tex clj ps1 ipynb diff patch",
  zip: "zip rar bz2 7z tar gz tgz xz tbz tbz2 txz",
};
const detected = {
  document: "n.media_type IN ('text/markdown','application/msword','message/rfc822') OR (n.media_type='text/plain' AND instr(n.name,'.')=0)",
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
  else if (filters.in && filters.in !== "trash") clauses.push("n.space_kind=" + bind(filters.in === "apps" ? "app" : filters.in));
  if (filters.creator) clauses.push("n.created_by_type='user' AND n.created_by=" + bind(filters.creator));
  if (filters.recipient || filters.sharedBy || filters.via) clauses.push(shareFilter(filters, bind));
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
    if (q && !filters.nameOnly)
      clauses.push("n.id NOT IN (" + textHits(q,bind) + ")");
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
