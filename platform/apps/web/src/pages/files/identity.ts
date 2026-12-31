import { useShell } from "../../shell";

export function useFilesIdentity() {
  const { viewer } = useShell();
  return {
    person: viewer?.person.id ?? "",
    workspace: viewer?.workspace.id ?? "",
    actor: [viewer?.person.id, viewer?.workspace.id].join("/"),
  };
}
