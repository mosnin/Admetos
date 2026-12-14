// The stranger: a computer-use agent given only the job sentence and the screen (docs/benchmark.md, rule 2). The
// harness talks to it through this interface only, so the provider is an adapter and nothing else knows its name.
// Tests use the deterministic stub; no API key is needed to run them.
import { readFileSync } from "node:fs";
import { z } from "zod";

/** What the agent may do to the screen: nothing a person could not. */
export type ScreenAction =
  | { type: "click"; x: number; y: number }
  | { type: "type"; text: string }
  | { type: "key"; key: string }
  | { type: "scroll"; x: number; y: number; dy: number }
  | { type: "done" }
  | { type: "give_up"; reason: string };

/** The screen, as the agent sees it: a picture and nothing else (no selectors, no DOM, no hints). */
export interface Screen {
  png: Uint8Array;
  width: number;
  height: number;
}

export interface StrangerTurn {
  sentence: string;
  screen: Screen;
  /** Every action taken so far in this job, so the agent can plan its next. */
  history: ScreenAction[];
}

export interface StrangerAgent {
  /** The provider and the exact pinned model version; results are reported per model. */
  readonly provider: string;
  readonly model: string;
  next(turn: StrangerTurn): Promise<ScreenAction>;
}

export const AgentConfig = z.object({
  provider: z.string().min(1),
  /**
   * The exact model version, pinned: an alias that moves under us ("latest", a bare family name) is refused, because
   * when the pinned model changes every product is re-baselined before any comparison.
   */
  model: z.string().regex(/^[a-z0-9][a-z0-9._-]*[0-9][a-z0-9._-]*$/i, "pin an exact model version"),
  /** The most actions a job may take before it counts as unfinished. */
  maxActions: z.number().int().min(1).max(500).default(80),
});
export type AgentConfig = z.infer<typeof AgentConfig>;

export const BenchmarkConfig = z.object({ agent: AgentConfig });
export type BenchmarkConfig = z.infer<typeof BenchmarkConfig>;

export function readConfig(path: string): BenchmarkConfig {
  const config = BenchmarkConfig.parse(JSON.parse(readFileSync(path, "utf8")));
  if (/^(latest|default|auto)$/i.test(config.agent.model) || /latest/i.test(config.agent.model)) throw new Error("the agent model must be pinned to an exact version");
  return config;
}

export type Adapter = (config: AgentConfig) => StrangerAgent;

/** Providers register an adapter here; the core never imports a provider. */
const adapters = new Map<string, Adapter>();
export function registerAdapter(provider: string, adapter: Adapter) {
  adapters.set(provider, adapter);
}

export function strangerFor(config: AgentConfig): StrangerAgent {
  const adapter = adapters.get(config.provider);
  if (!adapter) throw new Error(`no adapter for provider "${config.provider}"; the stub is offline only`);
  return adapter(config);
}

/**
 * The offline stub: a fixed plan of screen actions per sentence, replayed in order. Deterministic and network-free,
 * for tests of the loop around the agent. It is never used to score a product.
 */
export function stubAgent(plans: Record<string, ScreenAction[]>, model = "stub-1"): StrangerAgent {
  return {
    provider: "stub",
    model,
    async next(turn) {
      const plan = plans[turn.sentence];
      if (!plan) return { type: "give_up", reason: "no plan for this sentence" };
      return plan[turn.history.length] ?? { type: "done" };
    },
  };
}
registerAdapter("stub", (c) => stubAgent({}, c.model));

export interface StrangerResult {
  actions: ScreenAction[];
  /** Interactions as Effort counts them: every click, key command and scroll; typing into a focused field is not. */
  interactions: number;
  outcome: "done" | "gave_up" | "out_of_actions";
}

/** Drives one job: asks for an action, performs it on the screen, until done, given up, or out of actions. */
export async function runStranger(
  agent: StrangerAgent,
  sentence: string,
  screen: { capture(): Promise<Screen>; perform(a: ScreenAction): Promise<void> },
  maxActions: number,
): Promise<StrangerResult> {
  const actions: ScreenAction[] = [];
  while (actions.length < maxActions) {
    const a = await agent.next({ sentence, screen: await screen.capture(), history: [...actions] });
    if (a.type === "done") return { actions, interactions: count(actions), outcome: "done" };
    if (a.type === "give_up") return { actions, interactions: count(actions), outcome: "gave_up" };
    actions.push(a);
    await screen.perform(a);
  }
  return { actions, interactions: count(actions), outcome: "out_of_actions" };
}

const count = (actions: readonly ScreenAction[]) => actions.filter((a) => a.type !== "type").length;
