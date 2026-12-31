// Only the local test driver chooses the scope. A service derives it from the caller.
import { durableObjectLimiter, rateLimitedResponse } from "@admetos/sdk/ratelimit";
export { RateLimitCounter } from "@admetos/sdk/ratelimit";

export default {
  async fetch(request: Request, env: { COUNTERS: DurableObjectNamespace }) {
    const url = new URL(request.url);
    const [org, subject] = url.pathname.slice(1).split("/");
    if (!org || !subject) return new Response(null, { status: 400 });
    const decision = await durableObjectLimiter(env.COUNTERS, { timeoutMs: 10_000 }).take(org, [
      { key: org + "/subject/" + subject, max: 17, windowSeconds: 3600 },
      { key: org + "/all", max: 20, windowSeconds: 3600 },
    ]);
    return decision.ok ? new Response(null, { status: 204 }) : rateLimitedResponse(decision.retryAfterSeconds);
  },
};
