import { describe, expect, it } from "vitest";
import { rank, summary, words, type IndexedTool } from "../src/search.js";

const t = (app: string, name: string, description: string, properties: Record<string, unknown> = {}, required: string[] = []): IndexedTool => ({
  name: `${app}_${name}`,
  app: { id: app, name: app[0]!.toUpperCase() + app.slice(1) },
  tool: { name, description, inputSchema: { type: "object", properties, required } },
});

const TOOLS = [
  t("operate", "create_task", "Create a task in a list", { title: {}, listId: {} }, ["title"]),
  t("operate", "list_tasks", "List tasks in a list"),
  t("podium", "post_message", "Post a message to a channel", { channel: {}, body: {} }, ["channel", "body"]),
  t("scalar", "find_contact", "Find a contact by name or email", { email: {} }),
  t("scalar", "create_deal", "Create a deal for a company"),
  t("stored", "searchMemories", "Semantic search over stored memories"),
];
const top = (q: string) => rank(TOOLS, q).map((r) => r.tool.name);

describe("tool search", () => {
  it("splits names, drops filler and stems", () => {
    expect(words("searchMemories for the tasks")).toEqual(["search", "memory", "task"]);
  });

  it("puts the tool that does the thing first", () => {
    expect(top("create a task")[0]).toBe("operate_create_task");
    expect(top("send a message to the team")[0]).toBe("podium_post_message");
    expect(top("look up a person by email")[0]).toBe("scalar_find_contact");
    expect(top("search memories")[0]).toBe("stored_searchMemories");
    expect(top("scalar")).toEqual(["scalar_create_deal", "scalar_find_contact"]);
    expect(top("the a of")).toEqual([]);
    expect(top("zebra")).toEqual([]);
  });

  it("summarizes a tool with its arguments, optional ones marked", () => {
    expect(summary(TOOLS[0]!)).toEqual({ name: "operate_create_task", app: "operate", description: "Create a task in a list", arguments: ["title", "listId?"] });
  });
});
