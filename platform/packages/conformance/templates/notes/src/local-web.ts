// Synthetic issuer and cookie jar for the two offline exercises. Never import this into a deployment.
import { webFixture, type WebIdentity } from "@admetos/conformance";
import type { AtomicStore } from "@admetos/sdk/storage";
import { notes } from "./contract.js";
import { createWebsite } from "./web.js";

export async function localWebsite(store: AtomicStore) {
  const fixture = await webFixture(notes.manifest, notes.manifest.id);
  const site = createWebsite({ ...fixture.options, store, permit: () => true });
  const origin = new URL(notes.manifest.homepage).origin;
  const page = (cookie: string) => site.fetch(new Request(origin + "/", { headers: { cookie } }));
  const post = (path: string, cookie = "", fields: Record<string, string> = {}) => site.fetch(new Request(origin + path, {
    method: "POST", headers: { cookie, origin }, body: new URLSearchParams(fields),
  }));
  async function signIn(who: WebIdentity = fixture.person) {
    const first = await post("/sign-in");
    const url = fixture.authorize(first.headers.get("location")!, who);
    const pending = first.headers.getSetCookie()[0]!.split(";")[0]!;
    const reply = await site.fetch(new Request(url, { headers: { cookie: pending } }));
    const line = reply.headers.getSetCookie().find(s => s.startsWith("__Host-admetos-" + notes.manifest.id + "-session="));
    if (!line || reply.status !== 303) throw new Error("The test person could not sign in");
    return line.split(";")[0]!;
  }
  return { fixture, page, post, site, signIn };
}
