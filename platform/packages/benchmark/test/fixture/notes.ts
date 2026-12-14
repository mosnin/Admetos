// The fixture notes product as the harness meets it: its one job card and its product config.
import { JobCard } from "../../src/jobs.ts";
import { ProductConfig } from "../../src/product.ts";

export const baseCard = JobCard.parse({
  id: "notes-add",
  version: 1,
  product: "notes",
  sentence: "Add a note saying {text}, tagged {tag}",
  kind: "core",
  start: "/notes",
  personas: [
    { id: "ada", brings: { text: "Call the bank" }, wants: { tag: "home" } },
    { id: "ben", brings: { text: "Book the venue" }, wants: { tag: "work" } },
    { id: "cy", brings: { text: "Buy lemons" }, wants: { tag: "shop" } },
  ],
  fields: { "note.text": "{brings.text}", "note.tag": "{wants.tag}" },
  assert: [{ visible: { role: "button", name: "Delete {text}" } }],
  script: [
    { click: { role: "button", name: "New note" } },
    { fill: { role: "textbox", name: "Note" }, value: "{text}" },
    { fill: { role: "textbox", name: "Tag" }, value: "{wants.tag}" },
    { click: { role: "button", name: "Add" } },
  ],
  agent: [{ tool: "create_note", args: { text: "{text}", tag: "{wants.tag}" } }],
  writes: [{ kind: "note", effect: "create" }],
});

export const config = ProductConfig.parse({
  id: "notes",
  name: "Notes",
  acts: [
    {
      id: "delete-note",
      label: "Delete",
      query: { seed: "Groceries" },
      start: "/notes",
      steps: [{ click: { role: "button", name: "Delete Groceries" } }],
      gone: [{ absent: { role: "button", name: "Delete Groceries" } }],
      undo: [{ click: { role: "button", name: "Undo" } }],
      restored: [{ visible: { role: "button", name: "Delete Groceries" } }],
    },
  ],
});

