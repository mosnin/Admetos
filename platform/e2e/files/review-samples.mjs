import { build } from "esbuild";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { bytes, media, zip, pdf } from "./fixtures.mjs";
import { api, data } from "./session-api.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export async function templates(origin) {
  const webModules = new URL("../../apps/web/node_modules/", import.meta.url);
  const wasm = await readFile(new URL("@ironcalc/wasm-xlsx/wasm_bg.wasm", webModules));
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL("./review-templates.mjs", import.meta.url))],
    nodePaths: [fileURLToPath(webModules)],
    bundle: true,
    platform: "browser",
    format: "esm",
    target: "es2022",
    write: false,
    logLevel: "silent",
  });
  const source = Buffer.from(outputFiles[0].contents).toString("base64");
  const { office } = await import("data:text/javascript;base64," + source);
  return office(wasm, origin);
}

export const note = [
  "Field notes.md",
  "text/markdown",
  bytes(
    "# Walking the shore\n\nMeet at **the pier** at 9 am. Bring a pencil, a sketch pad and water.\n\n## Observation list\n\n- Look for the high tide line\n- Sketch the old moorings\n- Record one sound\n",
  ),
];
export const button = (page, name) => page.getByRole("button", { name, exact: true });

export async function populate(state, page, empty) {
  const session = await data(page, "session");
  assert.equal(session.person.id, state.people.owner.id);
  assert.equal(session.workspace.id, state.people.studio.id);
  assert.equal((await data(page, "drive/usage")).maxFileBytes, 64 * 1024 ** 2);
  const actor = { person: session.person.id, workspace: session.workspace.id };
  const ctx = session.filesContext;
  const send = (path, body) => data(page, "drive/" + path, { ctx, body });
  const folder = (name, space = "private") => send("folders", { name, space, parent: null, actor });
  async function add([name, mediaType, contents], folder = null, space = "private") {
    const buffer = Buffer.from(contents);
    assert(buffer.length > 0 && buffer.length < 1024 ** 2);
    const { handle } = await send("uploads", { name, bytes: buffer.length, space, actor, folder, mediaType, startIntent: randomUUID() });
    const path = "uploads/" + encodeURIComponent(handle);
    const part = await api(page, "drive/" + path + "/parts/1", { ctx, body: buffer.toString("base64"), binary: "base64" });
    assert.equal(part.status, 200);
    const item = await send(path + "/complete", {});
    assert.equal(item.name, name);
    assert.equal(item.space, space);
    return item;
  }

  if (empty) return { add, send };
  const project = await folder("Workshop");
  const shared = await folder("Field Studio", "workspace");
  const subject = await add(note);
  const image = await media(page);
  const code = bytes("export function cost(units: number, price: number) {\n  return units * price\n}\n");
  const list = bytes(
    "Stop,Arrival,Activity\nPier,09:00,Meet at the steps\nSalt marsh,10:30,Draw the tide line\nBoathouse,12:00,Compare field notes\n",
  );
  await add(["Stops.csv", "text/csv", list], project.id);
  await add(["Materials.ts", "text/plain", code]);
  await add([
    "Field kit.zip",
    "application/zip",
    await zip({ "Route/Stops.csv": list, "Route/Notes.md": note[2], "Sunset.png": image["Sunset.png"] }),
  ]);
  await add(["Fieldwork.pdf", "application/pdf", pdf("Pier, salt marsh and boathouse", { field: true })]);
  await add(["Sunset.png", "image/png", image["Sunset.png"]]);
  await add(["Waves.webm", "video/webm", image["Motion.webm"]]);
  await add(["Sound check.wav", "audio/wav", image["Sound check.wav"]], project.id);
  const docs = await templates(state.sites.WEB);
  for (const doc of docs) await add(doc);
  await add(
    ["Crew.md", "text/markdown", bytes("# Crew\n\nAmelia will lead the walk. Casey will bring the field guides.\n")],
    shared.id,
    "workspace",
  );
  return { add, send, subject, docs };
}
