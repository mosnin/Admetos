import { describe, expect, it } from "vitest";
import { webhookCandidates } from "../src/webhook-selection.js";
import { testD1 } from "./d1.js";

const type = "com.admetos.notes.entry.added";

describe("webhook candidates", () => {
  it.each(["both", "active", "final", "neither"])("keeps disjoint tenant and filter sets with %s indexes", async (which) => {
    const { raw, d1 } = testD1();
    try {
      if (which === "active" || which === "neither") raw.exec("DROP INDEX subscription_filter_final");
      if (which === "final" || which === "neither") raw.exec("DROP INDEX subscription_filter");
      const insert = raw.prepare(`INSERT INTO subscriptions
        (id, orgid, app, filter, endpoint, secret, created_at, disabled_at, disabled_reason, paused_until, quiet)
        VALUES (?, ?, ?, ?, 'https://example.org', 'fixture', 1, ?, ?, ?, ?)`);
      insert.run("a", "here", "a", type, null, null, null, null);
      insert.run("b", "here", "a", type, null, null, 1000, "{}");
      insert.run("c", "here", "removed", "com.admetos.*.entry.*", null, "uninstalled", null, null);
      insert.run("d", "here", "removed", "com.admetos.notes.*", 123, "uninstalled", null, null);
      insert.run("e", "here", "removed", type, 123, "failing", null, null);
      insert.run("f", "here", "removed", type + "_else", 123, "uninstalled", null, null);
      insert.run("g", "there", "removed", type, 123, "uninstalled", null, null);
      insert.run("h", "here", "different", type, 123, "uninstalled", null, null);
      insert.run("i", "here", "a", type + "_else", null, null, null, null);
      insert.run("j", "there", "a", type, null, null, null, null);
      const ordinary = await webhookCandidates(d1, "here", type);
      expect(ordinary.map((s) => s.id).sort()).toEqual(["a", "b", "c"]);
      expect(ordinary.find((s) => s.id === "b")).toEqual({ id: "b", app: "a", filter: type,
        quiet: "{}", instance: null, disabledAt: null, disabledReason: null });
      const removal = await webhookCandidates(d1, "here", type, "removed");
      expect(removal.map((s) => s.id).sort()).toEqual(["a", "b", "c", "d"]);
      // Unknown event shapes must still reach the service's forward test.
      const unknown = await webhookCandidates(d1, "here", "com.admetos.legacy", "removed");
      expect(unknown.map((s) => s.id).sort()).toEqual(["a", "b", "c", "d", "f", "i"]);
    } finally {
      raw.close();
    }
  });

  it("propagates directory-independent database errors to the queue without a second read", async () => {
    for (const cause of ["database unavailable", "no such index: subscription_filter_other", "no such table: subscriptions"]) {
      let count = 0;
      const db = { prepare() { count++; throw new Error(cause); } } as unknown as D1Database;
      await expect(webhookCandidates(db, "here", type)).rejects.toThrow(cause);
      expect(count).toBe(1);
    }
  });
});
