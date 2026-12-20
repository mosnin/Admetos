import { describe, it, expect } from "vitest";
import { spanRecorder } from "../src/spans.js";

async function exercise(reply: () => Response, n = 512, pace = false) {
  let calls = 0;
  const received = new Set<string>();
  const recorder = spanRecorder({ endpoint: "https://collector.invalid", fetch: async (_, init) => {
    calls++;
    const r = reply();
    if (r.ok) {
      const spans = JSON.parse(String(init!.body)).resourceSpans[0].scopeSpans[0].spans;
      for (const s of spans) received.add(s.spanId);
    }
    return r;
  }});
  for (let i = 1; i <= n; i++) {
    recorder.record({ name: "demo", service: "review", kind: "internal", status: "ok",
      traceId: i.toString(16).padStart(32,"0"), spanId: i.toString(16).padStart(16,"0"),
      startMs: 10, endMs: 11, attributes: {} });
    if (pace && i % 512 === 0) await recorder.flush();
  }
  await recorder.flush();
  return { calls, delivered: received.size, ...recorder.stats() };
}

describe("OTLP trace accounting", () => {
  it("separates partial acceptance from total success without replaying", async () => {
    expect(await exercise(() => Response.json({partialSuccess:{rejectedSpans:"10"}})))
      .toMatchObject({calls:1, exported:502, rejected:10, failed:0});
    expect(await exercise(() => Response.json({partialSuccess:{errorMessage:"warning"}})))
      .toMatchObject({calls:1, exported:512});
  });
  it.each(["not json", "null", "[]", '{"partialSuccess":null}', '{"partialSuccess":{"rejectedSpans":600}}',
    '{"partialSuccess":{"rejectedSpans":-1}}', '{"partialSuccess":{"rejectedSpans":"1.5"}}',
    '{"partial_success":{"rejected_spans":1}}', " ".repeat(20000)+"{}"])("holds invalid response %#", async body => {
    expect(await exercise(() => new Response(body))).toMatchObject({calls:1, unknown:512, exported:0});
  });
  it("bounds retries and observes long or permanent refusals", async () => {
    let once = true;
    expect(await exercise(() => {
      if (once) { once = false; return new Response(null, {status:503,headers:{"retry-after":"0"}}); }
      return Response.json({});
    },2048)).toMatchObject({delivered:2048, exported:2048,calls:5,failed:0});
    for (const status of [400,429,503]) {
      expect(await exercise(() => new Response(null,{status,headers:{"retry-after":"600"}})))
        .toMatchObject({calls:1,failed:512,exported:0});
    }
    expect(await exercise(() => new Response(null,{status:503}))).toMatchObject({calls:2,failed:512});
  });
  it("accounts for bounded bursts and paced batches",async () => {
    expect(await exercise(() => Response.json({}),10000)).toMatchObject({delivered:2560,exported:2560,dropped:7440});
    expect(await exercise(() => Response.json({}),10000,true)).toMatchObject({delivered:10000,exported:10000,dropped:0});
  });
});
