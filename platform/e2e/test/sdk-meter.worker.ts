// Closed synthetic scenarios on a private binding. No caller-provided prices, keys or tokens.
import { AdmetosError, productMeter, type MeterAction, type MeterCheck, type MeterPlan } from "@admetos/sdk/meter";

export default {
  async fetch(request: Request, env: { BILLING: Fetcher; ACCESS: string }) {
    const index = Number(new URL(request.url).pathname.slice(1));
    const parties = JSON.parse(env.ACCESS) as {
      orgId: string;
      appId: string;
      grant: { installationId: string; revision: number };
      access: string;
    }[];
    const actor = parties[index];
    if (!actor) return new Response(null, { status: 404 });
    const { access, ...scope } = actor;
    const saved = new Set<string>(),
      calls: [string, number][] = [];
    let lose = false;
    const host = {
      ...scope,
      agentId: "agt_report001",
      baseUrl: "https://billing.example.org",
      token: () => access,
      authorize: ({ plan }: MeterCheck) => saved.has(JSON.stringify(plan)),
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const r = await env.BILLING.fetch(String(input), init);
        const kind = JSON.parse(String(init?.body)).action.kind;
        calls.push([new URL(String(input)).pathname.split("/").pop() + "." + kind, r.status]);
        if (lose && r.ok) {
          lose = false;
          await r.body?.cancel();
          throw new Error("local lost reply");
        }
        return r;
      }) as typeof fetch,
    };
    const meter = productMeter(host);
    function save(action: MeterAction): MeterPlan {
      const plan = meter.prepare(action);
      saved.add(JSON.stringify(plan));
      return plan;
    }
    try {
      const usage = save({ kind: "usage", micros: 300, quantity: "3.0", idempotencyKey: "rows", meter: "report.rows" });
      const twins = await Promise.all(Array.from({ length: 6 }, () => productMeter(host).submit(usage)));
      const changed = await meter.inspect(
        save({ kind: "usage", micros: 301, meter: "report.rows", quantity: "3.0", idempotencyKey: "rows" })
      );
      const hold = await meter.submit(save({ kind: "hold", credits: 3, meter: "report.units", idempotencyKey: "limit" }));
      if (hold.state !== "recorded" || hold.kind !== "hold" || hold.replayed) throw new Error("missing hold");
      const holdId = hold.hold.id;
      const first = save({ kind: "capture", holdId, idempotencyKey: "first", micros: 1000 });
      const second = save({ kind: "capture", holdId, idempotencyKey: "second", micros: 1000 });
      const original = await meter.submit(first);
      lose = true;
      let lost = false;
      try {
        await meter.submit(second);
      } catch (e) {
        lost = e instanceof AdmetosError && e.code === "unavailable" && e.sent;
      }
      const closed = await meter.submit(save({ kind: "release", holdId }));
      const next = productMeter(host);
      const receipt = await next.inspect(next.restore(JSON.parse(JSON.stringify(second))));
      const before = await next.inspect(first);
      const refusal = await next.submit(
        save({ kind: "usage", idempotencyKey: "above", meter: "report.rows", micros: 4001 })
      );
      return Response.json({ twins, changed, hold, original, lost, closed, receipt, before, refusal, calls });
    } catch (error) {
      return Response.json({ code: error instanceof AdmetosError ? error.code : "scenario", calls }, { status: 500 });
    }
  },
};
