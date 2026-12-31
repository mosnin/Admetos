import type { DriveUploadTicket } from "@admetos/contracts";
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
  async function authorized(bearer: string, path: string, init: RequestInit) {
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
  const request = async (path: string, init: RequestInit = {}) => authorized(await options.accessToken(), path, init);
  const json = async <T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> =>
    (
      await request(
        path,
        body === undefined
          ? { signal }
          : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal },
      )
    ).json() as Promise<T>;

  // A transfer can only address the original ticket on our configured
  // origin. Never follow a returned URL or substitute the product's token.
  function transfer(ticket: DriveUploadTicket) {
    if (
      typeof ticket?.uploadId !== "string" ||
      !/^upl_[a-zA-Z0-9]{16,40}$/.test(ticket.uploadId) ||
      typeof ticket.token !== "string" ||
      !/^dut_[A-Za-z0-9]{32,64}$/.test(ticket.token)
    )
      throw new FilesError(502, "invalid_ticket");
    const path = "uploads/" + ticket.uploadId;
    const token = ticket.token;
    return {
      part: (number: number, body: Blob, signal?: AbortSignal) =>
        authorized(token, path + "/parts/" + number, { method: "PUT", body, signal }),
      complete: (signal?: AbortSignal) => authorized(token, path + "/complete", { method: "POST", signal }),
      status: (signal?: AbortSignal) => authorized(token, path, { signal, cache: "no-store" }),
      cancel: () => authorized(token, path, { method: "DELETE" }),
    };
  }
  return { request, json, transfer };
}
export type FilesTransport = ReturnType<typeof filesTransport>;
export type Transfer = ReturnType<FilesTransport["transfer"]>;
