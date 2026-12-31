import { InlineAction } from "../../components/actions";
import { useState } from "react";
import { useShell } from "../../shell";
import { useClient, useResource } from "../../lib/data";
import { linkPath } from "./attachments";
export function ProductOrigin({ id, version }: { id: string; version: string }) {
  const { viewer } = useShell(),
    client = useClient();
  const query = { op: "productOrigin" as const, id, version };
  const detail = useResource("files:origin:" + id + ":" + version, (c) => c.files(query), "fresh");
  const source = detail.data;
  const [error, fail] = useState("");
  if (!source || !viewer) return null;
  const responses = async () => {
    const tab = window.open("about:blank", "_blank");
    if (!tab) {
      fail("Allow a new tab to view responses.");
      return;
    }
    tab.opener = null;
    try {
      const current = await client.files(query);
      if (!current?.responses || current.responses !== source.responses || new URL(current.responses).protocol !== "https:") throw Error();
      tab.location.replace(current.responses);
      fail("");
    } catch {
      tab.close();
      fail("The response page is unavailable. Check your app connection.");
    }
  };
  return (
    <>
      <dt>Created with</dt>
      <dd>
        <bdi>{source.provider}</bdi> · <bdi>{source.label}</bdi>
      </dd>
      {source.original && (
        <>
          <dt>Original</dt>
          <dd>
            <a
              target="_blank"
              rel="noreferrer"
              className="files-link"
              href={linkPath({ workspace: viewer.workspace.id, id: source.original.id, version: source.original.versionId })}
            >
              <bdi>{source.original.name}</bdi> · v{source.original.version}
            </a>
          </dd>
        </>
      )}
      {source.responses && (
        <>
          <dt>Form</dt>
          <dd>
            <InlineAction type="button" className="files-link" onClick={() => void responses()}>
              Open responses in {source.provider} ↗
            </InlineAction>
            {error && <p role="alert">{error}</p>}
          </dd>
        </>
      )}
    </>
  );
}
