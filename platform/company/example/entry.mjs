// Build a credential-free motion sample with the actual access Worker's CSS,
// WebGL module, SnapCN Player, cue and transition. Never submit a form.
import { readFile, writeFile } from "node:fs/promises";
import worker, { render } from "../../access/login/dist/worker.mjs";
const save = (name, data) => writeFile("preview/" + name, data);
const asset = async (path) => {
  const res = await worker.fetch(new Request("https://admetos.si" + path), {});
  if (!res.ok) throw Error(path);
  return res;
};
const fonts = (source) =>
  source
    .replace(/\/_astro\/Inter[\w.-]+\.woff2\?v=4\.1/g, "inter.woff2")
    .replaceAll("/assets/fonts/inter-latin-opsz.woff2", "inter.woff2");
const template = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark"><meta http-equiv="Content-Security-Policy" content="default-src 'self'; connect-src 'none'; form-action 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:"><title>Admetos · Sign-in preview</title><link rel="stylesheet" href="foundation.css"></head><body class="ac" data-layout="auth" data-step="0"><div class="ac-shell"><div class="ac-main rounded-sheet"><div class="ac-col"><header class="ac-top"><a class="ac-brand" href="./"><img src="/brand-mark-96.png" width="28" height="28" alt="">Admetos</a></header><main><h1>Welcome to Admetos</h1>
<p>One email signs you in or creates your account.</p>
<form method="post" action="/login"><p><label for="example">Workspace</label><br><input id="example" type="text" readonly disabled value="Personal"></p>
<p><button type="submit" id="enter">Enter preview</button></p></form></main></div></div></div>
<template id="ad-entry-still"><div class="ad-lockup"><img data-orb src="admetos.png" alt=""><span data-wordmark>Admetos</span></div></template></body></html>`;
const html = fonts(render(template, new URL("https://admetos.si/login"), ""))
  .replace(
    "We’ll send a code to verify your email.",
    "",
  )
  .replaceAll("/admetos-mark-96.png", "admetos.png")
  .replaceAll("/login/", "")
  .replace("/assets/account-v1.css", "account-v1.css")
  .replace(
    /<a [^>]*class="ad-alt ad-existing".*?<\/a><div class="ad-or ad-existing">.*?<\/div>/,
    "",
  )
  .replace('<form method="post" action="/login">', "<form>")
  .replace(
    /<details class="ad-help">.*?<\/nav>/,
    '',
  );
if (/action=|name="email"|type="password"|href="\//.test(html))
  throw Error("Unexpected interactive entry field");
const base = await Promise.all(
  ["base", "console", "auth"].map((n) =>
    readFile("../apps/accounts/public/assets/" + n + ".css", "utf8"),
  ),
);
await save(
  "foundation.css",
  fonts(base.join("\n")) +
    "\n.ad-login #example{opacity:1;color:#bfc0c6;-webkit-text-fill-color:#bfc0c6}",
);
await save("entry.html", html);
for (const path of [
  "/assets/account-v1.css",
  "/login/admetos-v4.css",
  "/login/logo-orb-v4.js",
  "/login/field-v3.webp",
  "/login/field-wide-v3.webp",
]) {
  const response = await asset(path);
  const name = path.split("/").pop();
  await save(
    name,
    name.endsWith(".webp")
      ? new Uint8Array(await response.arrayBuffer())
      : fonts(await response.text()).replaceAll(
          "/admetos-mark-96.png",
          "admetos.png",
        ),
  );
}
const script = await (await asset("/login/admetos-prism-v4.js")).text();
const start = script.indexOf(" // Only the last step"),
  end = script.indexOf(" function begin(host,context)");
if (start < 0 || end <= start) throw Error("Entry hooks changed");
const playback = `
 document.querySelector("form").addEventListener("submit",event=>{
  event.preventDefault();
  if(quiet()||!Audio){location.replace("./");return}
  let context;
  try{context=new Audio();void context.resume().catch(()=>{})}catch{location.replace("./");return}
  const mount=document.createElement("div");
  mount.id='ad-orb';mount.inert=true;mount.setAttribute('aria-hidden','true');
  body.appendChild(mount);q('.ac-shell').inert=true;begin(mount,context);
 });
`;
const motion = (script.slice(0, start) + playback + script.slice(end))
  .replaceAll("/login/logo-orb-v4.js", "logo-orb-v4.js")
  .replaceAll("location.replace('/dashboard')", "location.replace('./')");
if (motion.includes("fetch("))
  throw Error("Preview may not make account requests");
await save("admetos-prism-v4.js", motion);
