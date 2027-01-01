// Setup's steps, in order. What is done is read from the workspace (SetupState), never a stored checklist,
// so the sidebar's Get started ring and the flow agree.
import type { SetupState } from "../../client/types";

export type SetupStepId = "workspace" | "products" | "agent" | "client" | "people";

export const SETUP_STEPS: { id: SetupStepId; label: string }[] = [
  { id: "workspace", label: "Name your workspace" },
  { id: "products", label: "Connect products" },
  { id: "agent", label: "Register your first agent" },
  { id: "client", label: "Choose an AI client" },
  { id: "people", label: "Invite people" },
];

export function stepsDone(s: SetupState): Record<SetupStepId, boolean> {
  return { workspace: s.done, products: s.products.length > 0, agent: !!s.agent, client: !!s.client, people: s.invited > 0 };
}
