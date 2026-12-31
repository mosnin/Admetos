import { origin } from "./references.js";

const defaultApi = "https://drive.admetos.org";

export interface FilesClientOptions {
  /** A fresh access token for DRIVE_AUDIENCE. Never pass it to the picker. */
  accessToken: () => Promise<string>;
  apiOrigin?: string;
  fetch?: typeof fetch;
}

export class FilesError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super("Files request failed (" + status + ", " + code + ")");
    this.name = "FilesError";
  }
}

/** This is the only module that sends credentials. Neither redirects nor
 * ambient cookies are allowed. The picker and actions do not depend on it. */
export function filesTransport(options: FilesClientOptions) {
  const base = origin(options.apiOrigin ?? defaultApi);
  const send = options.fetch ?? fetch;
  async function request(path: string, init: RequestInit = {}, uploadToken?: string) {
    const bearer = uploadToken ?? (await options.accessToken());
    if (!bearer) throw new FilesError(401, "unauthenticated");
    const headers = new Headers(init.headers);
    headers.set("authorization", "Bearer " + bearer);
    const r = await send(base + "/v1/" + path, { ...init, headers, redirect: "error", credentials: "omit" });
    if (!r.ok) {
      const body = (await r.json().catch(() => null)) as { error?: string } | null;
      throw new FilesError(r.status, typeof body?.error === "string" ? body.error : "unavailable");
    }
    return r;
  }
  const json = async <T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> =>
    (
      await request(
        path,
        body === undefined
          ? { signal }
          : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal },
      )
    ).json() as Promise<T>;

  return { request, json };
}
export type FilesTransport = ReturnType<typeof filesTransport>;
