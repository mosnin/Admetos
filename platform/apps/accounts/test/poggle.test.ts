import { describe, expect, it, vi } from "vitest";
import { Browser, cheapPasswordHasher, ISSUER, location, org, person, setup } from "./helpers.js";

const product = "/dashboard/products/poggle";
const notes = product + "?view=context";
const download = product + "?view=export";
const collection = JSON.stringify({
  date: "December 22, 2026",
  notes: [
    {slug:"govern",title:"Govern",area:"Products",summary:"Agent authority",next:"Check publication",sources:[
      {title:"Review & approve",url:"https://chatgpt.com/space/page_abc12",revision:4},
      {title:"Plain text",url:"other:untrusted",revision:5},
    ]},
    {slug:"core",title:"Core",area:"Platform",summary:"Build <notes>",next:"Verify",sources:[]},
  ],
});

describe("Poggle build context", () => {
  it("scopes the note list, search, sources and export to the verified personal owner", async () => {
    const read = vi.fn(async (_org:string, _subject:string, archive:boolean):Promise<string | null> => archive ? "UEs=" : collection);
    const env = await setup({passwordHasher:cheapPasswordHasher, poggle:read});
    const {owner, member} = await org(env,"team");
    env.config.PLATFORM_OWNER_IDS = owner.id;
    const {browser} = owner;
    const visitor = new Browser(env);
    for (const path of [notes, download]) {
      expect(location(await visitor.fetch(path))).toBe(ISSUER + "/login?next=" + encodeURIComponent(path));
      expect((await member.browser.fetch(path)).status).toBe(404);
      expect((await browser.fetch(path + "&org=team")).status).toBe(404);
    }
    expect(read).not.toHaveBeenCalled();
    expect(await (await browser.fetch(product)).text()).toContain("Open build context");
    expect(await (await member.browser.fetch(product)).text()).not.toContain("Open build context");
    const response = await browser.fetch(notes);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.text()).toContain("Build &lt;notes&gt;");
    expect(read).toHaveBeenCalledWith(expect.any(String),owner.id,false);
    const search = await (await browser.fetch(notes + "&q=APPROVE")).text();
    expect(search).toContain("Agent authority");
    expect(search).not.toContain("Build &lt;notes&gt;");
    expect(await (await browser.fetch(notes+"&area=Platform")).text()).not.toContain("Agent authority");
    const detail = await (await browser.fetch(notes + "&note=govern")).text();
    expect(detail).toContain("Check publication");
    expect(detail).toContain('href="https://chatgpt.com/space/page_abc12"');
    expect(detail).not.toContain("other:untrusted");
    expect((await browser.fetch(notes + "&note=unknown")).status).toBe(404);
    const file = await browser.fetch(download);
    expect(file.headers.get("content-type")).toBe("application/zip");
    expect(file.headers.get("cache-control")).toContain("no-store");
    expect(await file.text()).toBe("PK");
    read.mockResolvedValueOnce(null);
    expect((await browser.fetch(download)).status).toBe(404);
  });
  it("opens the selected workspace and setup through Admetos without implying app installation", async () => {
    const env = await setup({passwordHasher:cheapPasswordHasher});
    const {id,owner,member} = await org(env,"field-team");
    const link = 'https://poggle.admetos.si/auth/start?workspace=' + encodeURIComponent(id);
    for (const user of [owner,member]) {
      const shared = await (await user.browser.fetch(product + "?org=field-team")).text();
      expect(shared).toContain('href="' + link + '"');
      expect(shared).toContain('href="' + link + '&amp;next=%2Fapp%2Fsettings%2Fagents"');
      expect(shared).toContain('href="https://docs.admetos.si/poggle"');
      expect(shared).toContain("Not connected");
      expect(shared).not.toContain("Open build context");
      const own = await (await user.browser.fetch(product)).text();
      expect(own).toContain("Open Poggle workspace");
      expect(own).not.toContain(link);
    }
    const visitor = await person(env,"visitor@example.com");
    expect(await (await visitor.browser.fetch(product+"?org=field-team")).text()).not.toContain(link);
    expect(await (await member.browser.fetch("/dashboard/products/stored")).text()).not.toContain(link);
  });
  it("keeps the catalog available without a box binding", async () => {
    const env = await setup({passwordHasher:cheapPasswordHasher});
    const owner = await person(env,"owner@example.com");
    env.config.PLATFORM_OWNER_IDS = owner.id;
    expect(await (await owner.browser.fetch(product)).text()).not.toContain("Open build context");
    expect((await owner.browser.fetch(notes)).status).toBe(404);
    expect((await owner.browser.fetch(download)).status).toBe(404);
  });
});
