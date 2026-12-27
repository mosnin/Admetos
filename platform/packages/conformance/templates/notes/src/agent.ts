import { openAgentTurn, type AgentTurnOptions } from "@admetos/sdk/agent";
import type { InputOf } from "@admetos/sdk/app";
import { notes } from "./contract.js";

type Host = Omit<AgentTurnOptions<"get" | "save">, "allow" | "permit" | "maxCalls">;
type Edit = InputOf<typeof notes.tools.save>;

/**
 * The trusted host pins one reviewed edit from its private workflow before invoking
 * a model. Keep this host, its credential provider and the operation key private.
 * This local restriction does not satisfy a gateway or product approval.
 */
export function openNoteTurn(host: Host, authorized: Edit) {
  const { urn, version, requestId, value: { text } } = notes.tools.save.input.parse(authorized);
  return openAgentTurn(notes, {
    ...host, allow: ["get", "save"], maxCalls: 2,
    permit({ action, input, expected, operation }) {
      if (action.target !== urn) return false;
      if (action.tool === "get") return notes.tools.get.input.parse(input).prepare !== true;
      const proposed = notes.tools.save.input.parse(input);
      return action.tool === "save" && operation === requestId && proposed.requestId === requestId &&
        expected?.version === version + 1 && proposed.version === version && proposed.value.text === text;
    },
  });
}
