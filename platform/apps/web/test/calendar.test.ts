import { it, expect, describe } from "vitest";
import { readCalendar, checkedEmail, memberFor, calendarLimit } from "../src/pages/files/calendar";
import { candidates } from "../src/pages/files/people";
import type { Member } from "../src/client/types";
const owner: Member = { id: "usr_me", name: "Owner", email: "one@example.com", role: "owner", teams: [], online: false };
const guest: Member = { ...owner, id: "usr_jamie", name: "Jamie", email: "j@example.org" };
const applicant: Member = { ...guest, id: "inv_pending", invited: true, email: "join@example.org" };
const another: Member = { ...guest, id: "usr_jen", name: "Jen", email: "jab@example.org" };
const roster = [owner, guest, applicant, another];
describe("Calendar sharing review", () => {
  it("keeps address validation limited to a single ASCII mailbox", () => {
    expect(checkedEmail("  O'Neil+Field.2@Team.Example.COM  ")).toEqual("o'neil+field.2@team.example.com");
    for (const input of [
      "a..b@test.org",
      "name@example.com?subject=x",
      "first@site.net,other@site.net",
      "staff@local",
      "hello\nworld@example.org",
      "x".repeat(246) + "@test.org",
    ]) {
      expect(checkedEmail(input)).toBeUndefined();
    }
  });
  it("unfolds invitations, uses addresses independently of display names and skips rooms, resources, cancellation and alarms", () => {
    const input = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "SUMMARY:North\\, East\\nTr",
      " ails",
      "DTSTART;TZID=America/New_York:20260601T120000",
      "ORGANIZER:mailto:One@example.com",
      'ATTENDEE;CN="President: admin@foo.test":mailto:J@',
      " example.org",
      "ATTENDEE;PARTSTAT=ACCEPTED:mailto:j@example.org",
      "BEGIN:VALARM",
      "ATTENDEE:mailto:alarm@example.org",
      "END:VALARM",
      "ATTENDEE;CUTYPE=ROOM:mailto:room@example.org",
      "ATTENDEE;PARTSTAT=DECLINED:mailto:pat@example.net",
      "ATTENDEE;CUTYPE=RESOURCE:mailto:zoom@example.org",
      "ATTENDEE:mailto:foo@example.org?bcc=b@example.net",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "ATTENDEE:mailto:skip@example.org",
      "STATUS:CANCELLED",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    expect(readCalendar(input)).toEqual([
      { title: "North, East Trails", start: "2026-06-01", ignored: 4, attendees: ["one@example.com", "j@example.org"], references: [] },
    ]);
    expect(checkedEmail("user@example.com\ncc:admin@evil.example")).toBeUndefined();
    expect(readCalendar.bind(null, input.replace("BEGIN:VEVENT", "METHOD:CANCEL\nBEGIN:VEVENT"))).toThrow(/cancelled/);
    expect(readCalendar.bind(null, input.replace("END:VCALENDAR", ""))).toThrow();
    expect(readCalendar.bind(null, "a".repeat(calendarLimit + 1))).toThrow(/1 MiB/);
  });
  it("resolves unique active exact accounts and suggests recent people without adding a new identity", () => {
    expect(memberFor(roster, "join@example.org")).toBeUndefined();
    expect(memberFor(roster, guest.email)).toEqual(guest);
    expect(memberFor([...roster, { ...guest, id: "usr_2" }], guest.email)).toBeUndefined();
    expect(candidates(roster, [owner.id, another.id, "usr_removed"], "", owner.id)).toEqual([another]);
    expect(candidates(roster, [], "J@EX")).toEqual([guest]);
    expect(candidates(roster, [], "join")).toEqual([]);
  });
});
