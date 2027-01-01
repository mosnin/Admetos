import { useSearchParams } from "react-router";
import { ArrowUpRight } from "lucide-react";
import { ConnectCenter } from "../apollo/ConnectCenter";
import { slugPattern } from "../apollo/clients";
import { PageHead } from "../components/data";
import { Empty } from "../components/ui";
import { ISSUER } from "../lib/links";
import { useShell } from "../shell";

// The workspace comes from the authenticated session. Query parameters may
// pick a tab or a client, but can never supply a package URL or grant a role.
function destination(address: string, issuer: string, slug: string) {
  try {
    const server = new URL(address);
    const account = new URL(issuer);
    if (!slugPattern.test(slug) || server.protocol !== "https:" || account.protocol !== "https:" ||
      server.username || server.password || server.search || server.hash ||
      account.origin !== issuer.replace(/\/$/, "") || server.href !== address ||
      !server.pathname.endsWith("/" + slug)) return;
    return { base: address.slice(0, -(slug.length + 1)), issuer: account.origin };
  } catch { return; }
}

export function McpPage() {
  const { viewer, setup } = useShell();
  const [params] = useSearchParams();
  if (!viewer || !setup) return null;
  const ws = viewer.workspace;
  const target = destination(setup.mcpUrl, setup.issuer || ISSUER, ws.slug);
  const mismatch = params.has("workspace") && params.get("workspace") !== ws.slug;
  const account = target?.issuer ?? ISSUER;
  const href = account + "/connect" + (target && !mismatch ? "?org=" + encodeURIComponent(ws.slug) : "");
  const client = params.get("client") ?? (setup.client === "grok" ? "grok-build" : setup.client === "codex" ? "kit" : setup.client);
  return <>
    <PageHead title="AI connections" actions={
      <a href={href} className="orbit-button" data-variant="outline" data-size="sm" referrerPolicy="no-referrer">
        Authorizations<ArrowUpRight/>
      </a>
    }/>
    <div className="panel-scroll">
      <div className="page mcp-page">
        {!target || mismatch ?
          <Empty title={mismatch ? "A different workspace is open" : "Check the workspace address"}
            action={<a href={href} className="orbit-button">Choose in Accounts</a>}>
            Confirm the workspace in Accounts before installing an assistant.
          </Empty>
          : <ConnectCenter workspace={ws} client={client} entry={params.get("view")} app={params.get("app")}
              tool={params.get("tool")} provider={params.get("provider")} initialProfile={params.get("profile")} initialGuides={params.getAll("guide")}
              installed={setup.products} task={params.get("task")} target={target} key={ws.id + params.toString()}/>}
      </div>
    </div>
  </>;
}
