import { expect } from "vitest";
import type { Person, Tamper } from "./fake-accounts.js";
import type { World } from "./harness.js";

/**
 * A browser for Candor's member pages: a cookie jar (honouring `Max-Age=0`), no redirects followed unless asked,
 * HTML by default, and forms posted the way a page posts them (urlencoded, from Candor's origin, with the CSRF
 * token the last page carried).
 */
export function browser(w: World) {
  const jar = new Map<string, string>();
  let csrf = "";

  async function req(method: string, path: string, opts: { form?: Record<string, string | string[]>; multipart?: FormData; headers?: Record<string, string>; origin?: string | null } = {}) {
    const url = path.startsWith("http") ? path : `https://candor.sh${path}`;
    const headers: Record<string, string> = { accept: "text/html", "cf-connecting-ip": "198.51.100.9", ...(opts.headers ?? {}) };
    if (jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
    let body: string | FormData | undefined;
    if (opts.multipart) {
      // The browser sets the multipart boundary itself.
      body = opts.multipart;
      if (opts.origin !== null) headers.origin = opts.origin ?? "https://candor.sh";
    } else if (opts.form) {
      const f = new URLSearchParams();
      for (const [k, v] of Object.entries(opts.form)) for (const one of Array.isArray(v) ? v : [v]) f.append(k, one);
      body = f.toString();
      headers["content-type"] = "application/x-www-form-urlencoded";
      if (opts.origin !== null) headers.origin = opts.origin ?? "https://candor.sh";
    }
    const res = await w.app.request(url, { method, headers, ...(body !== undefined ? { body } : {}) });
    for (const sc of res.headers.getSetCookie()) {
      const [pair] = sc.split(";");
      const i = pair!.indexOf("=");
      const name = pair!.slice(0, i);
      const value = pair!.slice(i + 1);
      if (/Max-Age=0/.test(sc) || value === "") jar.delete(name);
      else jar.set(name, value);
    }
    const text = await res.text();
    const m = /name="csrf" value="([0-9a-f]{64})"/.exec(text);
    if (m) csrf = m[1]!;
    return { status: res.status, headers: res.headers, text, location: res.headers.get("location") };
  }

  return {
    req,
    jar,
    get csrf() {
      return csrf;
    },
    get: (path: string, headers: Record<string, string> = {}) => req("GET", path, { headers }),
    /** Post a page's form, with this session's CSRF token unless the form names its own. */
    post: (path: string, form: Record<string, string | string[]> = {}, opts: { origin?: string | null; headers?: Record<string, string> } = {}) => req("POST", path, { form: { csrf, ...form }, ...opts }),
    /** Post a page's `multipart/form-data` form with a file, with this session's CSRF token unless the fields name their own. */
    upload(path: string, fields: Record<string, string>, file: { name: string; type: string; data: Uint8Array | string }, opts: { origin?: string | null } = {}) {
      const fd = new FormData();
      for (const [k, v] of Object.entries({ csrf, ...fields })) fd.append(k, v);
      fd.append("file", new Blob([typeof file.data === "string" ? file.data : (file.data as Uint8Array<ArrayBuffer>)], { type: file.type }), file.name);
      return req("POST", path, { multipart: fd, ...opts });
    },
    /** Start at `/auth/login`, sign in at the fake Accounts as `person`, and come back. Answers the callback's response. */
    async signIn(person: Person, opts: { returnTo?: string; tamper?: Tamper } = {}) {
      const start = await req("GET", `/auth/login${opts.returnTo ? `?${new URLSearchParams({ return_to: opts.returnTo })}` : ""}`);
      expect(start.status).toBe(302);
      const back = w.accounts.authorize(start.location!, person, opts.tamper);
      const done = await req("GET", back);
      if (done.status === 303 && done.location?.startsWith("/")) await req("GET", done.location);
      return done;
    },
  };
}

export type Browser = ReturnType<typeof browser>;
