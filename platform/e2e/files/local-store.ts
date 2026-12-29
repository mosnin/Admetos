// Local integration only. The synthetic Notes server has a fixed app identity,
// just as the Web fixture has fixed signed-in members. Read-only and bound to
// the exact same installed, selected, unexpired revision as an app request.
import {instrument,metrics} from "./local-usage";
import prod, { DriveStore as OriginStore, type Env } from "../../apps/drive/src/index";
import { r2BlobStore } from "../../apps/drive/src/blob";
import { d1FullText } from "../../apps/drive/src/search";
import { selectedFile, selectedContent } from "../../apps/drive/src/connections";
export class DriveStore extends OriginStore {
  constructor(ctx:ExecutionContext,env:Env) {super(ctx,instrument(env))}
}
export { RateLimitCounter, FilesTextRoom } from "../../apps/drive/src/index";

export default {
  async fetch(request: Request, env: Env & { TEST_ONLY?: string }, ctx: ExecutionContext) {
    const url = new URL(request.url);
    if(env.TEST_ONLY==="files-loopback"&&url.hostname==="127.0.0.1"&&url.pathname==="/api/test-only/metrics"&&request.method==="POST"&&request.headers.get("x-fixture-meter")==="local")
      return metrics(url.searchParams.get("action"));
    const m = /^\/v1\/selections\/(fga_[a-z0-9]{32})(\/content)?$/.exec(url.pathname);
    if (!m) return prod.fetch(request, instrument(env), ctx);
    if (
      !env.DB ||
      !env.FILES ||
      !env.FILES_ACCOUNTS ||
      env.TEST_ONLY !== "files-loopback" ||
      url.hostname !== "127.0.0.1" ||
      request.method !== "GET" ||
      request.headers.get("authorization") !== "Bearer loopback-notes"
    )
      return new Response(null, { status: 404 });
    const p = { kind: "app" as const, appId: "notes", orgId: "org_studio", personal: false };
    const d = {
      db: env.DB,
      blobs: r2BlobStore(env.FILES),
      text: d1FullText(env.DB),
      now: Date.now,
      publicUrl: env.PUBLIC_URL,
      urlSecret: env.DRIVE_URL_SECRET!,
      filePrincipal: (input: import("@admetos/contracts").FilesAuthorityQuery) => env.FILES_ACCOUNTS!.principal(input),
      fileInstallation: (workspace: string, app: string, origin: string) => env.FILES_ACCOUNTS!.fileInstallation(workspace, app, origin),
    };
    try {
      return m[2]
        ? await selectedContent(d, p, m[1]!, {
            versionId: url.searchParams.get("version") ?? undefined,
            range: request.headers.get("range") ?? undefined,
          })
        : Response.json(await selectedFile(d, p, m[1]!));
    } catch {
      return new Response(null, { status: 404 });
    }
  },
};
