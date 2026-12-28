import { expect, it } from "vitest";
import { CollabServer } from "@admetos/collab";
import {
  TEST_AGENT, TEST_ORG, TEST_MCP_OTHER_ORG_ID, verifyMcpPilotIsolation, type McpPilotIsolationCase,
} from "@admetos/conformance";
import { collabHarness } from "./harness.js";

it("isolates signed Collab results where the subject, room, thread and comment IDs collide", async () => {
  const { raw, store, files, service } = collabHarness();
  try {
    const room = "engineering";
    async function seed(orgId: string, at: number, subject: string) {
      // Both local workspaces intentionally allocate the same sequence.
      let sequence = 0;
      const rooms = new CollabServer({ store, files, now: () => at,
        newId: prefix => prefix + "_" + String(++sequence).padStart(20, "0") });
      const owner = { id: "usr_writer0001", orgId, role: "owner" as const, kind: "person" as const };
      await rooms.createRoom(owner, { id: room, permissions: { defaultAccess: "read", agentCeiling: "read" } });
      const body = subject + " @[Reader](usr_test0001) and @[Scout](" + TEST_AGENT.id + ")";
      const thread = await rooms.createThread(owner, room, { body });
      return {
        list_threads: { room, threads: [{ id: thread.id, createdAt: at, updatedAt: at, resolved: false }] },
        list_comments: { room, thread: thread.id, comments: [{ id: thread.comments[0]!.id, createdAt: at, editedAt: null,
          text: body, authorKind: "person", clipped: false }] },
        recent_notifications: { notifications: [{ room, thread: thread.id, updatedAt: at, mentioned: true, unread: true }] },
      };
    }
    const first = await seed(TEST_ORG.id, 1_700_000_000_001, "First");
    const second = await seed(TEST_MCP_OTHER_ORG_ID, 1_700_000_000_002, "Second");
    expect(first.list_comments.thread).toBe(second.list_comments.thread);
    expect(first.list_comments.comments[0]!.id).toBe(second.list_comments.comments[0]!.id);
    const counts = () => raw.prepare("select total_changes() as n").get();
    const before = counts();
    const cases: McpPilotIsolationCase[] = [];
    for (const tool of ["list_threads", "list_comments", "recent_notifications"] as const) {
      const args: Record<string, string> = tool === "list_comments" ? { room, thread: first.list_comments.thread } : tool === "list_threads" ? { room } : {};
      const base = { tool, arguments: args, expected: first[tool], other: { access: "allow" as const, expected: second[tool] } };
      for (const role of ["member", "admin", "owner"] as const) cases.push({ ...base, principal: "person", role });
      cases.push({ ...base, principal: "agent" });
    }
    const { catalog, manifest } = service;
    const result = await verifyMcpPilotIsolation({
      manifest, listing: { tools: catalog.tools.map(t => t.wire) }, cases,
      create() {
        // Disposable membership in front of the real Collab room ACLs,
        // D1 queries, input and output schemas, and content projections.
        const active = new Set([TEST_ORG.id, TEST_MCP_OTHER_ORG_ID]);
        return {
          catalog, authorize: (who, action) => action.purpose === "call" && active.has(who.org.id),
          revoke() { active.delete(TEST_ORG.id); },
        };
      },
    });
    expect(result).toMatchObject({
      ok: true, isolation: 1, app: "collab", approved: false, tools: 3, pairs: 6, rolePairs: 12,
      parallelPairs: 24, executions: 60, denials: 12,
    });
    expect(JSON.stringify(result)).not.toMatch(/First|Second|engineering|usr_test|Scout|17000000|th_000/);
    expect(counts()).toEqual(before);
  } finally { raw.close(); }
}, 30_000);
