import { describe, expect, it } from "vitest";
import { controls, copy, matches, parseAria, targetPattern, words } from "../src/aria.ts";

const snap = `- banner:
  - heading "Drive" [level=1]
  - button "New folder"
- navigation "Spaces":
  - link "Drive":
    - /url: /drive
  - link "Trash"
- list:
  - listitem "Board pack":
    - button "Actions for Board pack"
- 'button "It''s fine"'
- textbox "Name": Board pack
- paragraph: Files you add appear here.`;

describe("the aria snapshot", () => {
  it("parses roles, names and nesting, and skips url properties", () => {
    const root = parseAria(snap);
    const names = controls(root).map((c) => `${c.role}:${c.name}`);
    expect(names).toEqual(expect.arrayContaining(["button:New folder", "link:Drive", "link:Trash", "button:Actions for Board pack", "button:It's fine", "textbox:Name"]));
    expect(names.some((n) => n.includes("/drive"))).toBe(false);
  });

  it("marks copy inside content (rows, list items) so record data is not judged as chrome", () => {
    const c = copy(parseAria(snap));
    expect(c.find((x) => x.control?.name === "New folder")?.content).toBe(false);
    expect(c.find((x) => x.control?.name === "Actions for Board pack")?.content).toBe(true);
    expect(c.find((x) => x.word === "appear")?.content).toBe(false);
  });

  it("matches a job card target by role and anchored name", () => {
    const cs = controls(parseAria(snap));
    const p = targetPattern({ role: "button", name: "Actions for {name}" });
    expect(cs.filter((c) => matches(c, p)).map((c) => c.name)).toEqual(["Actions for Board pack"]);
    expect(cs.some((c) => matches(c, targetPattern({ role: "button", name: "New" })))).toBe(false);
    expect(words("  two words, 3  ")).toEqual(["two", "words,", "3"]);
  });
});
