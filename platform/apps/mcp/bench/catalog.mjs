// Shared deterministic search workload, including its distinct-description variant.
const verbs = ["add", "create", "get", "edit", "remove", "lookup", "read", "find", "list", "post"];
const nouns = ["message", "file", "ticket", "note", "person", "event", "document", "table", "invoice", "contact", "page"];
export const queries = ["find", "lookup file", "show all tickets", "new event", "query documents by title", "owner", "post a message", "missingterm"];

export function generate(size, diverse = false) {
  // Deterministic permutation for these sizes, independent of search order.
  return Array.from({ length: size }, (_, j) => {
    const i = (j * 613 + 137) % size;
    const app = { id: "app-" + Math.floor(i/100), name: "Office " + Math.floor(i/100) };
    const verb = verbs[i%verbs.length];
    const noun = nouns[i%nouns.length];
    const name = [verb, noun, i].join("_");
    const tool = {
      name, title: verb + " " + noun,
      description: "Using the current workspace, " + verb + " a " + noun + " by title or reference.",
      inputSchema: { type: "object", properties: { title: { type: "string" }, owner: { type: "string" }, reference: { type: "string" } } },
    };
    if (diverse) {
      // Stress the index when description text is unique for every tool.
      tool.description += " In " + app.id + " use " + name +
        " to access a private record and verify its owner before displaying any related documents.";
    }
    return { name: app.id+"_"+name, app, tool };
  });
}
