import { expect, it } from "vitest";
import { Miniflare } from "miniflare";
import { toolChanges, type ToolPolicyDeclaration } from "@admetos/contracts";
import { migrateAccounts } from "@admetos/accounts/test/release-d1.js";
import { drainToolReleases, recordToolRelease } from "@admetos/accounts/src/tool-release.js";

it("records a release through D1, resumes with changed grants and emits once under competing drains", async () => {
  const name = "sdk-registration";
  const mf = new Miniflare({
    cf: false, logRequests: false, enableDevRegistry: false, telemetry: { enabled: false },
    workers: [{ config: {
      name, compatibilityDate: "2026-12-01",
      manifest: { mainModule: "worker.js", modulesRoot: new URL(".", import.meta.url).pathname, modules: {
        "worker.js": { type: "esm", contents: "export default { fetch() { return new Response(null); } }" },
      } },
      env: { DB: { type: "d1", id: "00000000-0000-4000-8000-000000000001" } },
    } }],
  });
  try {
    const binding = await mf.getD1Database("DB", name) as unknown as D1Database;
    const security = await migrateAccounts(binding);
    const previous: ToolPolicyDeclaration[] = [{ name: "save", effect: "write" }];
    const declarations: ToolPolicyDeclaration[] = [{ name: "save", effect: "destructive" }];
    const ids = Array.from({ length: 513 }, (_, i) => "org_" + String(i).padStart(4, "0"));
    await binding.batch([
      binding.prepare(`insert into organization (id,name,slug,createdAt)
        select value,value,value,1 from json_each(?)`).bind(JSON.stringify(ids)),
      binding.prepare(`insert into appInstallation (id,organizationId,appId,scopes,status,installedBy,createdAt,updatedAt,tools)
        select 'ins_' || id,id,'notes','[]','active','owner',1,1,? from organization`).bind(JSON.stringify(previous)),
    ]);
    const input = {
      actorId: "usr_operator", ip: "192.0.2.1", appId: "notes", clientId: "client_notes", created: false, rotated: false,
      release: { changes: toolChanges(previous, declarations), declarations },
    };
    await recordToolRelease(security.db, input);
    const groups = await binding.prepare("select json_array_length(members) as n from toolReleaseGroup order by n").all();
    expect(groups.results).toEqual([{ n: 1 }, { n: 256 }, { n: 256 }]);

    // A later approval, uninstall and erasure cannot change past membership or resurrect the IP.
    await binding.prepare("update appInstallation set tools = ?, status = 'removed'").bind(JSON.stringify(declarations)).run();
    await security.audit.forget(input.actorId);
    const run = () => drainToolReleases(security.db);
    const attempts = await Promise.all([run(), run()]);
    expect(attempts[0]! + attempts[1]!).toBe(3);
    expect(await run()).toBe(0);
    const observed = await binding.prepare(`select organizationId as id, ip, json_extract(detail, '$.pending') as pending
      from auditLog where action = 'installation.tools_changed' order by organizationId`).all();
    expect(observed.results).toEqual(ids.map((id) => ({ id, ip: null, pending: 1 })));
    expect(await binding.prepare("select count(*) as n from toolRelease").first("n")).toBe(0);
    expect(await binding.prepare("select count(*) as n from toolReleaseGroup").first("n")).toBe(0);
  } finally {
    await mf.dispose();
  }
}, 60_000);
