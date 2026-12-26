import type { Scope } from "@admetos/contracts";

/** RFC 6749 §2.3.1. Encode each form value before joining with the separator. */
export function basicAuth(clientId: string, clientSecret: string): string {
  const enc = (v: string) => encodeURIComponent(v).replace(/%20/g, "+");
  return `Basic ${btoa(`${enc(clientId)}:${enc(clientSecret)}`)}`;
}

export function machineForm(opts: { org: string; resource?: string; scopes?: Scope[] }): URLSearchParams {
  const body = new URLSearchParams({ grant_type: "client_credentials", org: opts.org });
  if (opts.resource) body.set("resource", opts.resource);
  if (opts.scopes?.length) body.set("scope", opts.scopes.join(" "));
  return body;
}
