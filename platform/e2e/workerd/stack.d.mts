import type { PolicyDecision, PolicyRequest } from "@admetos/contracts";
import type { setup } from "@admetos/accounts/test/helpers.js";

export declare const apps: readonly string[];
export declare const recordApps: readonly string[];
export declare const ownerApps: readonly string[];
/** Bundled by trusted test code, never read from the owner input tree. */
export type OwnerFixtures = boolean | readonly {
  app: string; artifact: string; expected: string; bundle: Uint8Array;
}[];
export declare function start(input: {
  bundles: string;
  privatePolicy?: { keys: string; controlled: boolean };
  rehearsal?: string;
  recordWorkers?: boolean;
  ownerWorkers?: OwnerFixtures;
  compare?: "keys" | "public" | "resolution" | "grants" | "plans" | "bursts" | "menus" | "directory" | "reuse";
  sqlite: Awaited<ReturnType<typeof setup>>["sqlite"];
  issuer: { BETTER_AUTH_SECRET: string };
  gateway: { MCP_CLIENT_ID: string; MCP_CLIENT_SECRET: string };
  approval(token: string, action: { type: "open"; request: unknown } | { type: "state"; org: string; handle: string } |
    { type: "report"; org: string; handle: string; request: unknown }): Promise<Response>;
  decide(token: string, request: PolicyRequest): Promise<PolicyDecision | undefined>;
}): Promise<{
  db(name: string): Promise<D1Database>;
  quota(secondary: boolean): Promise<import("@admetos/sdk/ratelimit").CounterNamespace>;
  send(name: string, url: string, options?: RequestInit): Promise<Response>;
  keyIssuer(mode: "read" | "compare"): Promise<typeof fetch>;
  privateIssuer(mode: "read" | "compare"): Promise<typeof fetch>;
  resolution(mode: "separate" | "combined"): Promise<typeof fetch>;
  replica: typeof fetch;
  unexpected: string[];
  health(): Promise<{
    clean: boolean;
    quality: { records: number; requestRecords: number; eventRecords: number };
    operations: Array<{
      operation: string; requests: number; serverFailures: number; clientErrors: number;
      toolErrors: number; rpcErrors: number; directoryPages: number; partialPages: number;
      outcomes: Record<string, number>; principals: Record<string, number>;
    }>;
    events: Record<string, number>;
    reasons: Record<string, number>;
  }>;
  dispose(): Promise<void>;
}>;
