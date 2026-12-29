import { z } from "zod";
import { type FileMeetingDay, type FileMeetingReply } from "@admetos/contracts";
import { executeTool, Refused, type Core, type Viewer } from "./service.js";
import { getConnection } from "./store.js";

// Fixed, read-only call on the owner's own primary calendar. Only this
// service ever sees provider ids, pagination tokens or other event data.
export const MEETINGS_LIST_TOOL = "GOOGLECALENDAR_EVENTS_LIST";
const fields =
  "nextPageToken,items(id,status,summary,start,end,updated,etag,attendeesOmitted,guestsCanSeeOtherGuests,organizer(self),attendees(email,self,responseStatus,resource))";
const pageSize = 50;
const invalid = () => new Refused(503, "provider_unavailable", "The calendar did not return a readable day.");
const changed = () => new Refused(409, "conflict", "The meeting changed. Review the calendar again.");
const page = z.object({
  items: z.array(z.unknown()).max(pageSize),
  nextPageToken: z
    .string()
    .max(2048)
    .regex(/^[a-zA-Z0-9+/_=.-]*$/)
    .nullish(),
});
const date = z.union([
  z.object({ dateTime: z.iso.datetime({ offset: true }) }).transform((d) => d.dateTime),
  z.object({ date: z.iso.date() }).transform((d) => d.date),
]);
const calendarItem = z.object({
  id: z.string().min(1).max(1024),
  etag: z.string().max(512).optional(),
  updated: z.string().max(80).optional(),
  summary: z.string().max(8192).optional(),
  status: z.enum(["confirmed", "tentative"]),
  start: date,
  end: date,
  attendeesOmitted: z.boolean().optional(),
  guestsCanSeeOtherGuests: z.boolean().optional(),
  organizer: z.object({ self: z.boolean().optional() }).optional(),
  attendees: z
    .array(
      z.object({
        email: z.string().max(512).optional(),
        self: z.boolean().optional(),
        resource: z.boolean().optional(),
        responseStatus: z.enum(["needsAction", "accepted", "tentative", "declined"]).optional(),
      }),
    )
    .max(100),
});
const address = z.email().max(254);
async function reference(value: unknown) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function ownLink(core: Core, org: string, viewer: Viewer, id: string) {
  const link = await getConnection(core.db, org, id);
  if (!link || link.toolkit !== "googlecalendar" || link.owner.kind !== "person" || link.owner.id !== viewer.id || link.status !== "active")
    throw new Refused(404, "not_found", "No such personal calendar.");
  return link;
}
function parsePage(data: unknown) {
  if (typeof data === "string") {
    try {
      data = JSON.parse(data);
    } catch {
      throw invalid();
    }
  }
  const checked = page.safeParse(data);
  if (!checked.success) throw invalid();
  return checked.data;
}

export async function filesMeetings(core: Core, org: string, viewer: Viewer, id: string, day: FileMeetingDay): Promise<FileMeetingReply> {
  const original = await ownLink(core, org, viewer, id);
  const options: Extract<FileMeetingReply, { kind: "meetings" }> = { kind: "meetings", meetings: [], skipped: 0, truncated: false };
  let chosen: Extract<FileMeetingReply, { kind: "attendees" }> | undefined;
  const seen = new Set<string>();
  let token: string | undefined;
  // Bound cost even on a malformed or non-advancing page. The browser
  // cannot specify a provider cursor or substitute a calendar id.
  for (let n = 0; n < 2; n++) {
    const answer = await executeTool(
      core,
      { orgId: org, app: "connections", principal: { kind: "person", id: viewer.id }, catalogOnly: true },
      {
        tool: MEETINGS_LIST_TOOL,
        connection: id,
        arguments: {
          calendarId: "primary",
          timeMin: day.from,
          timeMax: day.until,
          singleEvents: true,
          orderBy: "startTime",
          showDeleted: false,
          maxResults: pageSize,
          maxAttendees: 100,
          fields,
          ...(token ? { pageToken: token } : {}),
        },
      },
    );
    if (!answer.ok) {
      if (answer.error?.code === "not_connected") throw new Refused(409, "not_connected", "Reconnect the calendar first.");
      throw invalid();
    }
    const batch = parsePage(answer.data);
    for (const item of batch.items) {
      const parsed = calendarItem.safeParse(item);
      if (!parsed.success) {
        options.skipped++;
        continue;
      }
      const event = parsed.data;
      const start = Date.parse(event.start),
        end = Date.parse(event.end);
      if (
        event.attendeesOmitted ||
        seen.has(event.id) ||
        end <= start ||
        start >= Date.parse(day.until) ||
        end <= Date.parse(day.from) ||
        (event.guestsCanSeeOtherGuests === false && !event.organizer?.self) ||
        event.attendees.some((a) => a.self && a.responseStatus === "declined")
      ) {
        options.skipped++;
        continue;
      }
      seen.add(event.id);
      const people = new Set<string>();
      let ignored = 0;
      for (const attendee of event.attendees) {
        if (attendee.self) continue;
        const email = address.safeParse(attendee.email?.trim().toLowerCase());
        if (attendee.resource || attendee.responseStatus === "declined" || !email.success || people.has(email.data)) {
          ignored++;
          continue;
        }
        people.add(email.data);
      }
      if (!people.size) {
        options.skipped++;
        continue;
      }
      const attendees = [...people].sort();
      const title =
        Array.from(
          (event.summary ?? "")
            .replace(/[\p{Cc}\p{Cf}]/gu, " ")
            .replace(/\s+/gu, " ")
            .trim(),
        )
          .slice(0, 130)
          .join("")
          .slice(0, 130)
          .replace(/[\uD800-\uDBFF]$/, "") || "Untitled meeting";
      // Changing the day, account, event, visibility or address set forces
      // a fresh review. A reference is never proof of current access.
      const ref = await reference([
        org,
        viewer.id,
        id,
        day.from,
        day.until,
        event.id,
        event.etag,
        event.updated,
        event.status,
        event.start,
        event.end,
        title,
        attendees,
      ]);
      const meeting = { ref, title, start: event.start, count: attendees.length };
      if (day.pick === ref) {
        chosen = { kind: "attendees", meeting, attendees, ignored };
        break;
      }
      if (!day.pick) options.meetings.push(meeting);
    }
    if (chosen || !batch.nextPageToken) break;
    if (token === batch.nextPageToken) throw invalid();
    token = batch.nextPageToken;
    if (n === 1) options.truncated = true;
    else await ownLink(core, org, viewer, id);
  }
  const current = await ownLink(core, org, viewer, id);
  if (current.providerAccountId !== original.providerAccountId || current.providerUserId !== original.providerUserId) throw changed();
  if (!day.pick) return options;
  if (!chosen) throw changed();
  return chosen;
}
