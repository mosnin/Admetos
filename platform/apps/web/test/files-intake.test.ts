import { describe, expect, it } from "vitest";
import { estimate, inspect, resolveIntake } from "../src/pages/files/intake";
import { collectPages } from "../src/pages/files/paging";
import type { AdmetosClient } from "../src/client/port";
import type { DriveItem } from "../src/client/types";
const GiB = 1024 ** 3;
const usage = { bytes: GiB - 50, freeBytes: GiB, quota: 10 * GiB, reservedBytes: 50, microsPerGiBMonth: 20000 };
describe("upload review", () => {
  it("includes reservations, prior versions and the price above the allowance separately from the cap", () => {
    expect(estimate(usage, 2 * GiB)).toMatchObject({ over: 2 * GiB, price: 0.04, projected: 3 * GiB, exceeds: false });
    expect(estimate(usage, 9 * GiB + 1).exceeds).toBe(true);
  });
  it("never silently merges folders or replaces an ambiguous match", async () => {
    const group = {
      sources: [
        { file: new File(["hello"], "hello.md"), path: [] },
        { file: new File(["plan"], "plan.txt"), path: [] },
        { file: new File(["a"], "a.jpg"), path: ["Album"] },
        { file: new File(["b"], "b.jpg"), path: ["Album", "By date"] },
      ],
      target: { folder: null },
    };
    const check = await inspect(
      {
        files: async () => [
          { id: "one", versionId: "one-v1", name: "hello.md", matches: 1 },
          { id: "two", versionId: "two-v1", name: "plan.txt", matches: 2 },
          { id: "three", name: "Album", matches: 1 },
        ],
        driveUsage: async () => usage,
      } as unknown as AdmetosClient,
      group,
    );
    expect(check.conflicts).toHaveLength(3);
    const result = resolveIntake(group, check, { "file:0": "replace", "file:1": "replace" });
    expect(result[0]!.sources[0]?.file?.name).toBe("plan (2).txt");
    expect(result[0]!.sources.slice(1).map((s) => s.path)).toEqual([["Album (2)"], ["Album (2)", "By date"]]);
    expect(result[1]!.target).toEqual({ folder: null, replace: "one", baseVersionId: "one-v1" });
  });
  it("only replaces a matching name after checking the extra audience on that exact file",async()=>{
    const drop={root:null,proof:"a".repeat(64),nonce:crypto.randomUUID(),expires:Date.now()+50000};
    const group={sources:["one","two"].map(name=>({file:new File(["Hi"],name+".txt"),path:[]})),target:{folder:null,drop}};
    const client={files:async(input:{op:string;reviewReplacement?:boolean})=>{
      if(input.op!=="preflight")return null;
      expect(input.reviewReplacement).toBe(true);
      return [{id:"One",versionId:"first",name:"one.txt",matches:1},{id:"Two",versionId:"second",name:"two.txt",matches:1,
        audience:{proof:"b".repeat(64),direct:1,external:1,apps:0}}];
    },driveUsage:async()=>usage} as unknown as AdmetosClient;
    const check=await inspect(client,group);
    const result=resolveIntake(group,check,{"file:0":"replace","file:1":"replace"});
    expect(result[0]!.sources[0]?.file?.name).toBe("one (2).txt");
    expect(result[0]!.target).toEqual({folder:null,drop});
    expect(result[1]!.target).toEqual({folder:null,drop:{...drop,replace:"b".repeat(64)},replace:"Two",baseVersionId:"second"});
  });

  it("captures all 101 trash entries and refuses a changed result set during discovery", async () => {
    const items = Array.from({ length: 101 }, (_, i) => ({ id: String(i), trashedAt: "2026-12-01T00:00:00.000Z" }) as DriveItem);
    let total = 101;
    const client = {
      drive: async ({ cursor }: { cursor?: string }) =>
        cursor
          ? { folder: null, total, path: [], items: items.slice(100) }
          : { folder: null, total: 101, path: [], items: items.slice(0, 100), cursor: "100" },
    } as unknown as AdmetosClient;
    expect((await collectPages(client, { trash: true })).data.items).toEqual(items);
    total = 102;
    await expect(collectPages(client, { trash: true })).rejects.toThrow("Count changed");
  });
});
