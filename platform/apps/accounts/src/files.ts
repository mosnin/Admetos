// The Files picker can send a reference only to an active installation's
// exact registered web origin. A copy also needs its current attachment grant.
// Accounts never receives a file name, id, content or version.
import { DRIVE_APP_SCOPE, DRIVE_READ_SCOPE, DRIVE_WRITE_SCOPE } from "@admetos/contracts";
import { clientAppMetadata } from "./apps.js";
import { activeInstallation, list } from "./installations.js";
import type { Db } from "./org.js";

export async function fileRecipient(db: Db, orgId: string, app: string, origin: string, mode: string) {
  if (!/^[a-z][a-z0-9-]{1,39}$/.test(app) || !["reference", "copy"].includes(mode)) return null;
  if (!URL.canParse(origin) || new URL(origin).protocol !== "https:" || new URL(origin).origin !== origin) return null;
  const installation = await activeInstallation(db, orgId, app);
  if (!installation || (mode === "copy" && !installation.scopes.includes(DRIVE_APP_SCOPE))) return null;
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
  if (!client || client.disabled || clientAppMetadata(client.metadata)?.appId !== app) return null;
  const scopes = list(client.scopes);
  if (mode === "reference" ? !scopes.includes(DRIVE_READ_SCOPE) && !scopes.includes(DRIVE_WRITE_SCOPE) : !scopes.includes(DRIVE_APP_SCOPE))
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
  return { app, origin, mode, name: client.name || app, workspace: orgId };
}
