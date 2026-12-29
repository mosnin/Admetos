import type { Member } from "../../client/types";

export type Meeting = { title: string; start?: string; attendees: string[]; ignored: number; references: string[] };
export const calendarLimit = 1024 * 1024;
export const invitationPicker = {
  limit: 1,
  accept: { name: "Calendar invitations", extension: "ics", maximumBytes: calendarLimit },
};
// Accept a single plain address. The server still resolves the recipient.
// No display names, separators, folded lines or mailto query parameters.
const address = /^(?:[a-z0-9_'+-]+\.)*[a-z0-9_'+-]*[a-z0-9_+-]@(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/;
export const checkedEmail = (value: string) => {
  const clean = value.trim().toLowerCase();
  return clean.length <= 254 && address.test(clean) ? clean : undefined;
};
const skip = "No active meetings with email attendees were found. Choose a calendar invitation in .ics format.";

/** Split a property from its value without treating a colon inside a quoted
 * parameter as the separator. Ignore display names, attachments with bytes,
 * remote calendars, alarms, resources and groups. Nobody is preselected. */
function property(line: string) {
  let quoted = false;
  const parameters: string[] = [];
  let start = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') quoted = !quoted;
    if (quoted) continue;
    if (c === ";" || c === ":") {
      parameters.push(line.slice(start, i).toUpperCase());
      start = i + 1;
      if (c === ":") return { key: parameters[0], params: parameters.slice(1), value: line.slice(start) };
    }
  }
  return undefined;
}
const clean = (text: string) =>
  text
    .replace(/\\[nN]/g, " ")
    .replace(/\\([\\;,])/g, "$1")
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .trim()
    .slice(0, 130);
export function readCalendar(text: string, allowFiles = false): Meeting[] {
  if (!text || text.length > calendarLimit) throw new Error("Choose a calendar file up to 1 MiB.");
  const lines = text
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .replace(/\n[ \t]/g, "")
    .split("\n");
  if (lines[0]?.trim().toUpperCase() !== "BEGIN:VCALENDAR" || lines.length > 20000) throw Error(skip);
  const meetings: Meeting[] = [];
  let current: Meeting | undefined,
    cancelled = false,
    depth = 0,
    count = 0;
  for (const line of lines) {
    if (!line) continue;
    if (line.length > 8192) {
      if (current) current.ignored++;
      continue;
    }
    const field = property(line);
    if (!field) continue;
    const { key, params, value } = field;
    if (key === "BEGIN") {
      depth++;
      if (depth === 2 && value.toUpperCase() === "VEVENT") {
        cancelled = false;
        current = { title: "Untitled meeting", attendees: [], ignored: 0, references: [] };
      }
      continue;
    }
    if (key === "END") {
      if (depth === 2 && current) {
        if (value.toUpperCase() !== "VEVENT") throw Error(skip);
        if (!cancelled && (current.attendees.length || (allowFiles && current.references.length))) meetings.push(current);
        current = undefined;
      }
      if (--depth < 0) throw Error(skip);
      continue;
    }
    if (depth === 1 && key === "METHOD" && value.toUpperCase() === "CANCEL") throw Error("This calendar invitation is cancelled.");
    if (depth !== 2 || !current) continue;
    if (key === "SUMMARY") current.title = clean(value) || current.title;
    if (key === "DTSTART" && /^\d{8}(T\d{6}Z?)?$/.test(value))
      current.start = value.slice(0, 4) + "-" + value.slice(4, 6) + "-" + value.slice(6, 8);
    if (key === "STATUS" && value.toUpperCase() === "CANCELLED") cancelled = true;
    if (
      key === "ATTACH" &&
      value.length < 769 &&
      /^https?:\/\//i.test(value) &&
      current.references.length < 32 &&
      !current.references.includes(value)
    )
      current.references.push(value);
    if (key !== "ATTENDEE" && key !== "ORGANIZER") continue;
    if (++count > 1500) throw Error("Choose a calendar export with fewer than 1,500 attendees.");
    if (params.some((p) => /^(?:PARTSTAT="?DECLINED"?|CUTYPE="?(?:RESOURCE|ROOM|GROUP)"?|ROLE="?NON-PARTICIPANT"?)$/.test(p))) {
      current.ignored++;
      continue;
    }
    const email = /^mailto:/i.test(value) ? checkedEmail(value.slice(7)) : undefined;
    if (!email) {
      current.ignored++;
      continue;
    }
    if (!current.attendees.includes(email)) current.attendees.push(email);
  }
  if (depth !== 0 || !meetings.length) throw Error(skip);
  return meetings;
}
export function memberFor(members: Member[], email: string) {
  const found = members.filter((m) => !m.invited && m.id.startsWith("usr_") && !!m.email && m.email.toLowerCase() === email);
  return found.length === 1 ? found[0] : undefined;
}
