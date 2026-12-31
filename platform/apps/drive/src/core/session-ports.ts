import type { CoeditCommand, CoeditReplies, LiveCommand, LiveReplies } from "@admetos/contracts";

export type CoeditRequest = { user: string; input: CoeditCommand };

type Value = CoeditReplies[keyof CoeditReplies] | { ok: true; contributors: string[] };

export type CoeditResponse = { value: Value } | { error: "forbidden" | "invalid" | "conflict" | "rate_limited" | "too_large" };

export interface CoeditPort {
  office(req: CoeditRequest): Promise<CoeditResponse>;
}

type Open = LiveReplies["liveJoin"];

type Poll = LiveReplies["liveSync"];

type Frozen = { text: string; lease: string; contributors: string[] };

export type LiveRequest =
  | { user: string; op: "join"; source: string }
  | { user: string; op: "sync"; input: Extract<LiveCommand, { op: "liveSync" }> }
  | { user: string; op: "leave"; ticket: string }
  | { user: string; op: "freeze"; ticket: string; at: number }
  | { op: "finish"; lease: string; published: boolean };

export type SessionValue = Open | Poll | Frozen | { ok: true };

type Failure = "conflict" | "forbidden" | "too_large" | "invalid" | "rate_limited";

export type LiveResponse = { value: SessionValue } | { error: Failure };

export interface LivePort {
  run(request: LiveRequest): Promise<LiveResponse>;
}

export type LiveSpace = (key: string) => LivePort;
