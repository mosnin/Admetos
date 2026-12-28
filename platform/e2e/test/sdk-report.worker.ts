// Only the local fixture exposes object storage and lets a test advance a clock.
import { HeldCallStore } from "../../apps/mcp/src/waitpoint.js";

interface Env { HOLDS: DurableObjectNamespace; STAGE: string }

export class ReportFixture extends HeldCallStore {
  constructor(private readonly fixture: DurableObjectState, env: Env) {
    super(fixture, {
      now: () => this.tick ?? Date.now(),
      async report(orgId, handle, outcome) {
        const key = "observations";
        const previous = await fixture.storage.get<unknown[]>(key) ?? [];
        await fixture.storage.put(key, [...previous, { orgId, handle, outcome, stage: env.STAGE }]);
        if (env.STAGE === "offline") throw new Error("offline");
      },
    });
  }

  private tick?: number;

  override async fetch(request: Request) {
    const path = new URL(request.url).pathname;
    if (path === "/advance") {
      this.tick = (await this.fixture.storage.getAlarm())!;
      try { await this.alarm(); } finally { this.tick = undefined; }
    }
    if (path === "/advance" || path === "/inspect") return Response.json({
      row: (await this.fixture.storage.get("call")) ?? null,
      wake: await this.fixture.storage.getAlarm(),
      observations: (await this.fixture.storage.get("observations")) ?? [],
    });
    return super.fetch(request);
  }
}

export default {
  async fetch(request: Request, env: Env) {
    const id = env.HOLDS.idFromName(new URL(request.url).searchParams.get("handle")!);
    return env.HOLDS.get(id).fetch(request);
  },
};
