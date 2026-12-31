// Every screen, rendered to HTML in each account shape (new solo, solo with agents, team), from the fake's
// own answers. Loading and error states are rendered from the shared primitives they all go through.
import { renderToReadableStream, renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { App, preloadScreens } from "../src/app";
import { fakeClient, PREVIEW_REQUEST, type Scenario } from "../src/client/fake";
import { ClientError } from "../src/client/port";
import { Load } from "../src/components/load";
import { DataProvider, type Resource } from "../src/lib/data";

// A reader always checks access on entry. Server rendering runs no effects,
// so simulate a completed response separately from any prior cached file.
// Keep the real hook active to exercise the initial, unverified screen too.
vi.mock("../src/pages/files/reader-source", async (original) => {
  const { useReaderSource } = await original<typeof import("../src/pages/files/reader-source")>();
  const { useResource } = await import("../src/lib/data");
  return {
    useReaderSource(id: string, tick: number) {
      const current = useReaderSource(id, tick);
      const verified = useResource("verified-reader:" + id, (c) => c.driveFile(id));
      return verified.data ? verified : current;
    },
  };
});

async function seedFor(scenario: Scenario): Promise<Map<string, unknown>> {
  const c = fakeClient(scenario);
  const agents = await c.agents();
  const seed = new Map<string, unknown>([
    ["viewer", await c.viewer()],
    ["home", await c.home()],
    ["agents", agents],
    ["approvals:waiting", await c.approvals("waiting")],
    ["approvals:decided", await c.approvals("decided")],
    ["work:everything", await c.work("everything")],
    ["records", await c.records()],
    ["connections", await c.connections()],
    ["drive", await c.drive()],
    ["files:profile", await c.files({op:"profile"})],
    ["files:display", await c.driveDisplay()],
    ["files:policy", await c.files({op:"policy"})],
    ["files:inbox", await c.files({op:"inbox"})],
    ["drive:trash", await c.drive({ trash: true })],
    ["drive:usage", await c.driveUsage()],
    ["drive:search:", []],
    ...(scenario === "new" ? [] : ([["drive:fld_reports", await c.drive({ folder: "fld_reports" })], ["drive:file:fl_q4", await c.driveFile("fl_q4")]] as [string, unknown][])),
    ["wallet", await c.wallet()],
    ["cards", await c.cards()],
    ["mandates", await c.mandates()],
    ["policies", await c.policies()],
    ["audit", await c.audit()],
    ["members", await c.members()],
  ]);
  if (scenario === "org") {
    const kept = await c.driveNewFolder({ name: "Kept for me", parent: null, space: "private" });
    await c.driveTrash(kept.id);
    seed.set("drive:trash:private", await c.drive({ trash: true, space: "private" }));
  }
  for (const a of agents) {
    seed.set(`agent:${a.id}`, await c.agent(a.id));
    seed.set(`chat:${a.id}`, await c.chat(a.id));
  }
  return seed;
}

async function render(scenario: Scenario, path: string, verified = true): Promise<string> {
  const seed = await seedFor(scenario);
  if (verified && path.includes("file:fl_q4")) seed.set("verified-reader:fl_q4", await fakeClient(scenario).driveFile("fl_q4"));
  await preloadScreens();
  // The Files reader and inspector load only on demand. Wait for the
  // nested Suspense boundaries too. Server rendering still runs no effects,
  // so a cached file alone must never expose its details.
  const errors: unknown[] = [];
  const html = await renderToReadableStream(
    <MemoryRouter initialEntries={[path]}>
      <DataProvider client={fakeClient(scenario)} seed={seed}>
        <App />
      </DataProvider>
    </MemoryRouter>,
    { onError: (error) => { errors.push(error); } },
  );
  await html.allReady;
  if (errors.length) throw errors[0];
  return new Response(html).text();
}

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");

describe("screens", () => {
  it("keeps file details private while a previous visit awaits a fresh access check", async () => {
    const page = text(await render("org", "/files?item=urn:admetos:drive:file:fl_q4&details=1", false));
    expect(page).toContain("File preview");
    expect(page).not.toContain("Everyone in Northwind");
    expect(page).not.toContain("Version 1");
  });

  it("a brand-new solo account sees a complete first run, not an empty app", async () => {
    const home = text(await render("new", "/"));
    expect(home).toContain("Get set up");
    expect(home).toContain("0 of 3");
    expect(home).toContain("Bring your first agent");
    expect(home).not.toContain("Members");
    expect(text(await render("new", "/agents"))).toContain("No agents yet");
    expect(text(await render("new", "/work"))).toContain("No work yet");
    expect(text(await render("new", "/drive"))).toContain("No files yet");
    expect(text(await render("new", "/connections"))).toContain("Nothing connected yet");
    expect(text(await render("new", "/chat"))).toContain("No one to talk to yet");
  });

  it("a team admin sees what waits on them, who is working, and the team chrome", async () => {
    const home = text(await render("org", "/"));
    expect(home).toContain("Waiting on you");
    expect(home).toContain("Needs you");
    expect(home).toContain("Spend by agent");
    expect(home).toContain("Members");
    const org = text(await render("org", "/org"));
    expect(org).toContain("Invite");
    expect(org).toMatch(/Here now|Last seen/);
    expect(org).toContain("Invitations waiting");
    expect(org).toContain("Customer success and support operations");
  });

  it("the sidebar names the app's own places; connections and billing stay with Accounts", async () => {
    const html = await render("org", "/");
    const sidebar = text(/<aside aria-label="Admetos"[^>]*>[\s\S]*?<\/aside>/.exec(html)?.[0] ?? "");
    for (const place of ["Home", "Agents", "Work", "Chat", "Files", "Approvals", "Members"]) expect(sidebar).toContain(place);
    expect(sidebar).not.toContain("Connections");
    expect(sidebar).not.toContain("Billing");
    // Approvals sits with the main places, not under a heading of its own.
    expect(sidebar).not.toContain("Control");
    expect(sidebar.indexOf("Approvals")).toBeLessThan(sidebar.indexOf("Members"));
  });

  it("a solo account's members page is one invitation and no org chrome", async () => {
    const solo = text(await render("solo", "/org"));
    expect(solo).toContain("Invite people");
    expect(solo).not.toContain("Here now");
    expect(solo).not.toContain("Teams");
  });

  it.each([
    ["/agents", "Working"],
    ["/agents/agt_01scout", "Claims met"],
    ["/agents/agt_01scout", "Runs"],
    ["/work", "All work"],
    ["/work", "Activity"],
    ["/connections", "Every connection"],
    ["/governance", "Held calls"],
    ["/chat/agt_01scout", "Which leads from the trade show"],
    ["/governance", "Waiting"],
    ["/governance/mandates", "Standing"],
    ["/governance/rules", "Rules"],
    ["/governance/audit", "Recent"],
    ["/billing", "By agent"],
    ["/billing", "Ledger"],
    ["/drive", "Northwind workspace"],
    ["/drive", "Open location"],
    ["/drive?folder=fld_reports", "Northwind workspace Reports"],
    ["/drive?folder=fld_reports", "Northwind members can edit"],
    ["/files", "Files"],
    ["/files", "Starred"],
    ["/drive?folder=fld_reports", "November close"],
    ["/drive", "New folder"],
    ["/files", "Storage"],
    ["/drive?view=trash", "The trash is empty"],
    ["/drive?view=trash&space=private", "Kept for me"],
    ["/drive?item=urn:admetos:drive:file:fl_q4", "Q4 investor update.md Share Download Details"],
    ["/drive?item=urn:admetos:drive:file:fl_q4&details=1", "Everyone in Northwind"],
    ["/drive?item=urn:admetos:drive:file:fl_q4&details=1", "Version 1"],
    ["/org?member=usr_eli", "Agents they own"],
    ["/chat", "Conversations"],
    ["/chat/agt_09close", "This ask has closed"],
    ["/nowhere", "Nothing here"],
  ])("%s renders", async (path, expected) => {
    expect(text(await render("org", path))).toContain(expected);
  });

  it("a file request's link draws its folder, its note and a way to send files, and no app around them", async () => {
    const seed = await seedFor("org");
    const c = fakeClient("org");
    seed.set(`request:${PREVIEW_REQUEST}`, await c.fileRequest(PREVIEW_REQUEST));
    await preloadScreens();
    const html = text(
      renderToString(
        <MemoryRouter initialEntries={[`/r/${PREVIEW_REQUEST}`]}>
          <DataProvider client={c} seed={seed}>
            <App />
          </DataProvider>
        </MemoryRouter>,
      ),
    );
    expect(html).toContain("Reports");
    expect(html).toContain("November receipts, please");
    expect(html).toContain("Choose files");
    // Nothing of the workspace: no navigation, no other files.
    expect(html).not.toContain("Drive");
    expect(html).not.toContain("November close");
  });

  it("a solo account's roster has no owner column or owner filter", async () => {
    const solo = text(await render("solo", "/agents"));
    expect(solo).toContain("Roster");
    expect(solo).not.toContain("Any owner");
    expect(text(await render("org", "/agents"))).toContain("Any owner");
  });

  it("draws an agent's ask in chat as the approval it names, loaded by id", async () => {
    const html = text(await render("solo", "/chat/agt_01scout"));
    expect(html).toContain("Approve");
  });

  it("never draws a status dot for an agent: only people have presence", async () => {
    for (const path of ["/", "/agents", "/agents/agt_01scout"]) {
      const html = await render("org", path);
      expect(html).not.toMatch(/aria-label="(Online|Away)"/);
    }
    expect(await render("org", "/org")).toMatch(/aria-label="(Online|Away)"/);
  });
});

describe("states", () => {
  const draw = (r: Resource<string>) => text(renderToString(<Load r={r}>{(d) => <p>{d}</p>}</Load>));
  const reload = () => {};
  it("loading keeps the row geometry", () => {
    expect(renderToString(<Load r={{ status: "loading", data: undefined, error: undefined, reload }}>{() => null}</Load>)).toContain('role="status"');
  });
  it("errors say what happened, and pending says not connected", () => {
    expect(draw({ status: "error", data: undefined, error: new ClientError("offline"), reload })).toContain("You are offline");
    expect(draw({ status: "error", data: undefined, error: new ClientError("pending", "ADR 0052"), reload })).toContain("Not connected yet");
    expect(draw({ status: "error", data: undefined, error: new ClientError("forbidden"), reload })).not.toContain("Try again");
  });
  it("stale data stays on screen with a line saying why", () => {
    expect(draw({ status: "ready", data: "kept", error: new ClientError("offline"), reload })).toContain("Showing what you last saw");
  });
});
