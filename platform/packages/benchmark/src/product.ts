// A product as the harness meets it: where its preview starts, which acts are destructive, and the manifest it
// declares. Written by the platform team beside the job cards, never by the product's own team.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { z } from "zod";
import { Check, Step } from "./jobs.ts";

export const Act = z.object({
  id: z.string(),
  /** What the act does, as a person would say it. */
  label: z.string(),
  /** Persona query parameters for the data the act runs on. */
  query: z.record(z.string(), z.string()).default({}),
  start: z.string().startsWith("/"),
  steps: z.array(Step).min(1),
  /** What shows the act happened (the state was lost from where it was). */
  gone: z.array(Check).min(1),
  /** The way back through the interface. Empty: the product offers none. */
  undo: z.array(Step).default([]),
  /** What shows the state came back. */
  restored: z.array(Check).default([]),
  /** Irreversible in the world (a sent message, a payment): a confirmation or delayed send is accepted instead of undo. */
  worldIrreversible: z.boolean().default(false),
  /**
   * The confirmation that stands in for undo: after the first `at` steps the product must be asking, `cancel` answers
   * no, and `kept` shows nothing was lost. An irreversible act is forgiving only when this is seen to hold.
   */
  confirm: z.object({ at: z.number().int().min(1), cancel: z.array(Step).min(1), kept: z.array(Check).min(1) }).optional(),
});
export type Act = z.infer<typeof Act>;

export const ProductConfig = z.object({
  id: z.string(),
  name: z.string(),
  /** The app manifest(s) this product declares, relative to this file. */
  manifests: z.array(z.string()).default([]),
  /** The query parameter that makes the preview refuse every write (failure injection for the false-success gate). */
  failQuery: z.record(z.string(), z.string()).optional(),
  /**
   * A window property the preview reads at each call: set to true once the first screen has loaded, every later call
   * refuses. Preferred to `failQuery`, which also breaks the reads the job needs before it can reach a write.
   */
  failArm: z.string().regex(/^[A-Za-z_$][\w$]*$/).optional(),
  /** Font sizes (px) the design system allows; empty skips the type check. */
  typeScale: z.array(z.number()).default([]),
  acts: z.array(Act).default([]),
  /** Hosts the product may reach besides those its manifests name (the preview's own origin is always allowed). */
  hosts: z.array(z.string()).default([]),
  /** Destructive controls are found by name: a crawl opens every menu on the visited states and reads these. */
  destructive: z.string().default("delete|remove|trash|purge|discard|revoke|unshare|disconnect|erase"),
});
export type ProductConfig = z.infer<typeof ProductConfig>;

export interface Manifest {
  id: string;
  name?: string;
  homepage?: string;
  auth?: { redirectUris?: string[]; postLogoutRedirectUris?: string[]; backchannelLogoutUri?: string; scopes?: string[]; agents?: { scopes: string[] } };
  events?: { publishes?: { type: string }[]; subscribes?: { filter: unknown; endpoint: string }[] };
  mcp?: { url: string; tools?: { name: string; effect: string; target?: { argument: string } }[] };
  objects?: { kind: string; is: string; url: string }[];
  links?: { pattern: string }[];
}

export function readProduct(path: string): { config: ProductConfig; manifests: Manifest[] } {
  const config = ProductConfig.parse(JSON.parse(readFileSync(path, "utf8")));
  const manifests = config.manifests.map((m) => JSON.parse(readFileSync(resolve(dirname(path), m), "utf8")) as Manifest);
  return { config, manifests };
}

/** Every host a manifest names: its homepage, redirect and logout URIs, MCP endpoint, object URLs, webhook endpoints. */
export function declaredHosts(manifests: readonly Manifest[], extra: readonly string[] = []): Set<string> {
  const hosts = new Set(extra);
  const add = (u: string | undefined) => {
    if (!u) return;
    try {
      hosts.add(new URL(u.replace(/\{[^}]+\}/g, "x")).hostname);
    } catch {
      // not a URL
    }
  };
  for (const m of manifests) {
    add(m.homepage);
    m.auth?.redirectUris?.forEach(add);
    m.auth?.postLogoutRedirectUris?.forEach(add);
    add(m.auth?.backchannelLogoutUri);
    add(m.mcp?.url);
    m.objects?.forEach((o) => add(o.url));
    m.events?.subscribes?.forEach((s) => add(s.endpoint));
  }
  return hosts;
}
