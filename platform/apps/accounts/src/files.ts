// The Files picker can send a reference only to an active installation's
// exact registered web origin. A copy also needs its current attachment grant.
// Accounts never receives a file name, id, content or version.
import { parseUrn, type FileLinkTarget, DRIVE_APP_SCOPE, DRIVE_READ_SCOPE, DRIVE_WRITE_SCOPE } from "@admetos/contracts";
import { resolveUrn } from "./resolve.js";
import { clientAppMetadata } from "./apps.js";
import { activeInstallation, list } from "./installations.js";
import type { Db } from "./org.js";

export async function fileRecipient(db: Db, orgId: string, app: string, origin: string, mode: string) {
  return (await resolveFileProduct(db, orgId, app, origin, mode))?.recipient ?? null;
}
async function resolveFileProduct(db: Db, orgId: string, app: string, origin: string, mode: string) {
  if (!/^[a-z][a-z0-9-]{1,39}$/.test(app) || !["reference", "copy", "grant", "folder"].includes(mode)) return null;
  if (!URL.canParse(origin) || new URL(origin).protocol !== "https:" || new URL(origin).origin !== origin) return null;
  const installation = await activeInstallation(db, orgId, app);
  if (!installation || ((mode === "copy" || mode === "grant") && !installation.scopes.includes(DRIVE_APP_SCOPE))) return null;
  const client = await db.findOne<{
    name?: string | null;
    uri?: string | null;
    redirectUris?: unknown;
    scopes?: unknown;
    metadata?: unknown;
    disabled?: boolean | null;
  }>({
    model: "oauthClient",
    where: [
      { field: "softwareId", value: app },
      { field: "applicationType", value: "web" },
    ],
  });
  const metadata = clientAppMetadata(client?.metadata);
  if (!client || client.disabled || metadata?.appId !== app) return null;
  const scopes = list(client.scopes);
  if (
    mode === "reference" || mode === "folder"
      ? !scopes.includes(DRIVE_READ_SCOPE) && !scopes.includes(DRIVE_WRITE_SCOPE)
      : !scopes.includes(DRIVE_APP_SCOPE)
  )
    return null;
  const registered = [client.uri ?? "", ...list(client.redirectUris)];
  if (
    !registered.some((value) => {
      if (!URL.canParse(value)) return false;
      const url = new URL(value);
      return url.protocol === "https:" && !url.username && !url.password && url.origin === origin;
    })
  )
    return null;
  return { recipient: { app, origin, mode, name: client.name || app, workspace: orgId }, installation, actions: metadata.fileActions };
}

// Only the private InstallationDirectory service receives this value.
// Reinstalling or changing the installation invalidates old selections,
// even if a teardown event hasn't yet reached the Files worker.
export async function fileInstallation(db: Db, org: string, app: string, origin: string) {
  const resolved = await resolveFileProduct(db, org, app, origin, "grant");
  if (!resolved) return null;
  const stamp = new Date(resolved.installation.updatedAt).getTime();
  if (!Number.isFinite(stamp)) return null;
  return { epoch: resolved.installation.id + "." + stamp, name: resolved.recipient.name, ...(resolved.actions ? { actions: resolved.actions } : {}) };
}

/** The owning app must still be installed and declare this kind on
 * a registered HTTPS host. Events independently checks the card's audience. */
export async function fileTarget(db:Db,orgId:string,urn:string):Promise<FileLinkTarget|null>{
 const parsed=parseUrn(urn);
 if(!parsed||parsed.app==="drive"||[".",".."].includes(parsed.id))return null;
 const install=await activeInstallation(db,orgId,parsed.app);
 if(!install)return null;
 const target=await resolveUrn(db,urn);
 if(!target.ok||target.resolved.app!==parsed.app)return null;
 const client=await db.findOne<{name?:string|null;disabled?:boolean;metadata?:unknown}>({
   model:"oauthClient",where:[{field:"softwareId",value:parsed.app},{field:"applicationType",value:"web"}]
 });
 if(!client||client.disabled||clientAppMetadata(client.metadata)?.appId!==parsed.app)return null;
 const stamp=new Date(install.updatedAt).getTime();
 if(!Number.isFinite(stamp))return null;
 return {app:parsed.app,name:client.name||parsed.app,url:target.resolved.url,is:target.resolved.is,epoch:install.id+"."+stamp};
}
