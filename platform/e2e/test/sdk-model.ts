import { expect } from "vitest";
import { chatModel } from "../../packages/residents/src/adapters.js";
import type { ModelMessage } from "../../packages/residents/src/ports.js";
import { openNoteModel } from "../../packages/conformance/templates/notes/src/agent.js";

type Host = Parameters<typeof openNoteModel>[0];
type Step = { name: string; parameters: { properties: { step: { enum: [string] } }; required: string[] } };

/** Run the resident wire adapter without a provider credential or network connection. */
export async function reviewedModelEdit(
  host: Host, selected: Parameters<typeof openNoteModel>[1], approved: string, privateStrings: string[],
) {
  const bodies: string[] = [];
  let invalid = true;
  const provider = chatModel({
    url: "https://example.invalid/model", gatewayToken: async () => "fixture-only", admetosAlias: "test",
    async fetch(url, init) {
      expect(String(url)).toBe("https://example.invalid/model");
      expect(new Headers(init?.headers).get("cf-aig-authorization")).toBe("Bearer fixture-only");
      const body = String(init?.body);
      for (const hidden of [host.orgId, host.agentId, selected.urn, selected.requestId, ...privateStrings,
        "requestId", "operationKey", "expectedVersion", "recordVersion", "version", "argumentsHash",
        "issuer", "fieldnotes_get", "fieldnotes_save", "com.admetos", "registered", "receipt", "mandate"]) {
        // Keep even the test credential out of assertion output.
        expect(body.includes(hidden)).toBe(false);
      }
      bodies.push(body);
      const { tools, messages } = JSON.parse(body) as { tools: { function: Step }[]; messages: unknown[] };
      expect(tools).toHaveLength(1);
      const { name, parameters } = tools[0]!.function;
      const read = name === "read_note";
      expect(name).toBe(read ? "read_note" : "propose_edit");
      expect(Object.keys(parameters.properties).sort()).toEqual(read ? ["step"] : ["step", "value"]);
      expect(parameters.required).toEqual(read ? ["step"] : ["step", "value"]);
      if (!read) {
        expect(messages.at(-1)).toEqual({
          role: "tool", tool_call_id: "read", content: JSON.stringify({ untrusted: true, data: { value: { text: "First note" } } }),
        });
      }
      const step = parameters.properties.step.enum[0];
      const args = invalid ? "{" : JSON.stringify({ step, ...(!read ? { value: { text: "Reviewed edit" } } : {}) });
      return Response.json({ choices: [{ message: { content: null, tool_calls: [{
        id: read ? "read" : "edit", type: "function", function: { name, arguments: args },
      }] } }] });
    },
  });

  const base = {
    org: host.orgId, route: { via: "admetos" as const, model: "local/writer" },
    messages: [{ role: "user", content: "Read the note and propose the reviewed edit." }] as ModelMessage[],
  };
  const stopped = await openNoteModel(host, selected, () => false);
  const initial = stopped.offer(["get"]);
  const malformed = await provider.complete({ ...base, tools: [...initial.tools], signal: stopped.signal });
  // parseArgs in the resident adapter translates malformed JSON into {}.
  expect(malformed.toolCalls[0]!.arguments).toEqual({});
  await expect(initial.respond(malformed.toolCalls)).rejects.toMatchObject({ code: "invalid_argument", sent: false });
  expect(stopped.status().phase).toBe("closed");

  invalid = false;
  let reviews = 0;
  const model = await openNoteModel(host, selected, (text, request) => {
    reviews++;
    expect(request.untrusted).toMatchObject({ app: "fieldnotes", tool: "get" });
    expect(request.operation).toBe(selected.requestId);
    expect(request.expected?.version).toBe(selected.version + 1);
    return text === approved;
  });
  try {
    const first = model.offer(["get"]);
    const reading = await provider.complete({ ...base, signal: model.signal, tools: [...first.tools] });
    const result = await first.respond(reading.toolCalls);
    if (result.kind !== "read") throw new Error("Expected one projected read");
    base.messages.push({ role: "assistant", content: reading.text, toolCalls: reading.toolCalls }, result.message);
    const second = model.offer(["save"]);
    const draft = await provider.complete({ ...base, signal: model.signal, tools: [...second.tools] });
    const write = await second.respond(draft.toolCalls);
    expect(write).toMatchObject({ kind: "write", submission: {
      kind: "attempted", outcome: { kind: "result", value: { version: 2, principal: { kind: "agent", id: host.agentId } } },
    } });
    expect(write).not.toHaveProperty("message");
    expect(reviews).toBe(1);
    expect(model.status().phase).toBe("closed");
    // One malformed read, a new read and its following draft, including the transcript.
    expect(bodies.map((body) => new TextEncoder().encode(body).length)).toEqual([465, 465, 942]);
  } finally {
    model.close();
  }
}
