import { describe, expect, it } from "vitest";
import { CheckoutError, readCheckout, sendCheckout, toMinorUnits, waitForCheckout, type Checkout } from "../src/cards.js";

const checkout: Checkout = { checkoutUrl: "https://cards.admetos.org/v1/payments/cpy_0123456789abcdef/checkout", checkoutToken: "chk_0123456789abcdefghijklmnop" };
const paused = { psp: "stripe", url: "https://api.processor.test/v1/tokens", method: "POST" as const, headers: { "content-type": "application/x-www-form-urlencoded" }, body: "card=placeholder" };

function vault(answers: { status: number; json: unknown; headers?: Record<string, string> }[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = (async (url: RequestInfo | URL, init: RequestInit = {}) => {
    calls.push({ url: String(url), init });
    const a = answers.shift()!;
    return new Response(JSON.stringify(a.json), { status: a.status, headers: { "content-type": "application/json", ...(a.headers ?? {}) } });
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

const answer = (status: string, extra: Record<string, unknown> = {}) => ({ status: 200, json: { paymentId: "cpy_0123456789abcdef", status, approvalUrl: null, declineReason: null, response: null, ...extra } });

describe("the checkout client", () => {
  it("sends the paused request once, with the token as bearer, and never follows a redirect", async () => {
    const v = vault([answer("awaiting_approval", { approvalUrl: "https://vault.example/approve" })]);
    const a = await sendCheckout(checkout, paused, { fetch: v.fetch });
    expect(a.status).toBe("awaiting_approval");
    expect(v.calls[0]!.url).toBe(checkout.checkoutUrl);
    expect(v.calls[0]!.init.redirect).toBe("manual");
    expect((v.calls[0]!.init.headers as Record<string, string>).authorization).toBe(`Bearer ${checkout.checkoutToken}`);
    expect(JSON.parse(v.calls[0]!.init.body as string)).toEqual({ psp: "stripe", request: { url: paused.url, method: "POST", headers: paused.headers, body: paused.body } });
  });

  it("will not send the token anywhere but a vault checkout over https", async () => {
    const v = vault([]);
    for (const url of ["http://cards.admetos.org/v1/payments/cpy_0123456789abcdef/checkout", "https://cards.admetos.org/elsewhere", "https://cards.admetos.org/v1/payments/cpy_0123456789abcdef/checkout?x=1", "not a url"]) {
      await expect(readCheckout({ ...checkout, checkoutUrl: url }, { fetch: v.fetch })).rejects.toBeInstanceOf(CheckoutError);
    }
    expect(v.calls).toHaveLength(0);
  });

  it("surfaces the vault's refusal with its code", async () => {
    const v = vault([{ status: 409, json: { error: "checkout_closed", message: "This checkout was already sent" } }]);
    await expect(sendCheckout(checkout, paused, { fetch: v.fetch })).rejects.toMatchObject({ code: "checkout_closed", status: 409 });
  });

  it("waits through slow-downs until the card holder answers", async () => {
    const v = vault([answer("awaiting_approval"), { status: 429, json: { error: "slow_down", message: "Read again later" }, headers: { "retry-after": "5" } }, answer("approved", { response: { status: 200, headers: {}, body: "{}" } })]);
    const slept: number[] = [];
    const a = await waitForCheckout(checkout, { fetch: v.fetch, sleep: async (ms) => void slept.push(ms) });
    expect(a.status).toBe("approved");
    expect(a.response).toEqual({ status: 200, headers: {}, body: "{}" });
    expect(slept).toEqual([3_000, 5_000]);
  });

  it("re-exports exact money conversion", () => {
    expect(toMinorUnits("19.99", "USD")).toBe(1999);
  });
});
