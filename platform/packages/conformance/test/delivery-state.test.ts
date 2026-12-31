import { describe, expect, it } from "vitest";
import { ENDING_ORGS, runConformance, type AppUnderTest } from "../src/index.js";
import { deskApp } from "./fake-product.js";

const other = "lifecycle.other-app-removal-ignored";
const cross = "lifecycle.cross-org-ignored";
const ordered = "webhook.out-of-order-converges";

async function outcome(app: AppUnderTest, id: string) {
  const result = (await runConformance(app)).results.find((r) => r.id === id);
  expect(result).toBeDefined();
  expect(result!.notApplicable).toBeUndefined();
  return result!;
}

describe("which changes belong to the delivery", () => {
  it("compares delivery state before checking a session that records use", async () => {
    const app = deskApp();
    let reads = 0;
    const { results } = await runConformance({
      ...app,
      async snapshot() { return { ...(await app.snapshot!() as object), reads }; },
      async sessionLive(org, userId) {
        reads++;
        return app.sessionLive!(org, userId);
      },
    });
    expect(reads).toBeGreaterThan(2);
    for (const id of [other, cross]) expect(results.find((r) => r.id === id)).toEqual({ id, ok: true });
  });

  it("checks access even when no domain table changed", async () => {
    const app = deskApp();
    let checks = 0;
    const r = await outcome({
      ...app,
      async sessionLive(org, userId) {
        if (org === ENDING_ORGS.otherapp) return ++checks === 1;
        return app.sessionLive!(org, userId);
      },
    }, other);
    expect(checks).toBe(2);
    expect(r.detail).toContain("stopped opening the app");
  });

  it.each([other, cross])("sees a temporary change on every %s delivery", async (id) => {
    const app = deskApp();
    const row = { active: true };
    let touched = 0;
    const r = await outcome({
      ...app,
      // Simulate a store handing the caller live nested objects.
      async snapshot() { return { ...(await app.snapshot!() as object), row }; },
      async receiveWebhook(body, headers) {
        const status = await app.receiveWebhook!(body, headers);
        const e = JSON.parse(body);
        const selected = id === other
          ? e.orgid === ENDING_ORGS.otherapp
          : e.data?.userId === "usr_conformance_crossorg" && e.orgid !== e.data.org;
        if (selected && touched < 2) {
          row.active = !row.active;
          touched++;
        }
        return status;
      },
    }, id);
    expect(touched).toBe(2);
    expect(row.active).toBe(true);
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("state changed");
  });

  it("takes the before image of a shared nested record even without a second mutation", async () => {
    const app = deskApp();
    const row = { enabled: true };
    const r = await outcome({
      ...app,
      async snapshot() { return { row }; },
      bookkeeping: [],
      async receiveWebhook(body, headers) {
        const status = await app.receiveWebhook!(body, headers);
        if (JSON.parse(body).orgid === ENDING_ORGS.otherapp) row.enabled = false;
        return status;
      },
    }, other);
    expect(row.enabled).toBe(false);
    expect(r.detail).toContain("state changed");
  });

  it("captures the ordered result before the other sample updates a shared object", async () => {
    const app = deskApp({ arrivalOrder: true });
    const shared = { value: "", marker: "private row value" };
    const r = await outcome({
      ...app,
      ordering: {
        ...app.ordering!,
        async state(subject) {
          shared.value = JSON.stringify(await app.ordering!.state(subject));
          return shared;
        },
      },
    }, ordered);
    expect(r.ok).toBe(false);
    expect(r.detail).toBe("the reordered deliveries produced a different record state");
    expect(r.detail).not.toContain(shared.marker);
  });
});
