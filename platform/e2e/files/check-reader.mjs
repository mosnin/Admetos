// Read only an Orca debug log created for the private fixture desktop.
// Never echo its text. The log may include addresses and unrelated events.
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";

const path = process.argv[2];
assert.ok(path, "Pass the fixture's Orca debug log as the only argument");
const log = await readFile(path, "utf8");
const spoken = log.split("\n").filter((line) => line.includes("SPEECH OUTPUT:"));
const expected = [
  "Acorn brief.txt toggle button not pressed",
  "Space to select",
  "Selected 1 item",
  "Basil budget.csv toggle button pressed",
  "Space to deselect",
  "Selected 2 items",
  "Selection cleared",
  "Actions for Basil budget.csv menu",
  "Preview",
  "Download",
  "Basil budget.csv toggle button not pressed",
  "Close details button",
  "Clover notes.md toggle button not pressed",
  // Some versions expand text (including loading status) instead of the dialog role.
  /Clover notes\.md(?:,|\s)(?:.*\s)?3 of 3\b/,
  "Close preview button",
  "Clover notes.md toggle button not pressed",
  "Search in Files entry",
];
let start = 0;
for (const phrase of expected) {
  const i = spoken.findIndex((line, i) => i >= start && (typeof phrase === "string" ? line.includes(phrase) : phrase.test(line)));
  assert(i >= 0, "Missing or out of order in the screen reader's output — " + phrase);
  start = i + 1;
}
assert(!spoken.some((line) => line.includes("DownloadOpening") || line.includes("Preview3 of 3")), "Concatenated controls in speech output");
console.log("Orca announced all " + expected.length + " checkpoints in order.");
