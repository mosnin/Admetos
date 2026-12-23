import { html } from "hono/html";
import { privateHeaders } from "./company.js";

// A real form first. The existing Accounts action still owns naming, verification
// and return addresses. A browser without the enhancement can enter the workspace.
export function orbitPage(options: { name?: string; tools?: boolean; error?: string } = {}) {
  const identity = !options.name;
  const content = identity ? html`
    <h1>Welcome to Admetos</h1>
    <p>Your account includes every Admetos app. Choose the name people and agents will see.</p>
    <form method="post" action="/welcome">
      <input type="hidden" name="next" value="/dashboard">
      <input type="hidden" name="orbit" value="1">
      <p><label for="name">Display name</label><input id="name" type="text" name="name" autocomplete="name" maxlength="100" placeholder="First and last name" required aria-describedby="error"></p>
      ${options.error ? html`<div id="error" role="alert">${options.error}</div>` : html`<div id="error" role="alert" hidden></div>`}
      <p><button type="submit">Continue</button></p>
    </form>` : html`<h1>Welcome to Admetos</h1><p><a href="/dashboard">Open workspace</a></p>`;
  const page = html`<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#0a0a0a"><meta name="color-scheme" content="dark">
<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="same-origin">
<title>Welcome to Admetos</title>
<link rel="icon" href="/admetos-mark-96.png">
<link rel="preload" href="/_astro/InterDisplay-Regular-subset.DjZSG2o8.woff2?v=4.1" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/_astro/InterVariable-subset.BEj7YJOv.woff2?v=4.1" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/assets/base.css"><link rel="stylesheet" href="/assets/console.css">
<link rel="stylesheet" href="/assets/auth.css"><link rel="stylesheet" href="/assets/floor.css">
<link rel="stylesheet" href="/assets/account-v1.css"><link rel="stylesheet" href="/login/admetos-v5.css">
<link rel="stylesheet" href="/assets/orbit/welcome.css">
<script src="/login/admetos-prism-v5.js" defer></script>
<script type="module" src="/assets/orbit/start.js"></script>
</head>
<body class="ac ad-login" data-layout=auth>
<div id="frame" class="ac-shell" data-screen="${identity ? 'identity' : 'start'}" data-name="${options.name ?? ""}" data-tools="${options.tools ? "yes" : "no"}">
  <div class="ad-field" aria-hidden="true"><picture><source media="(min-width:681px)" srcset="/login/field-wide-v3.webp"><img src="/login/field-v3.webp" alt=""></picture><canvas id="ad-prism"></canvas></div>
  <div id="world" aria-hidden="true"><canvas></canvas></div>
  <div class="ac-main"><div class="ac-col">
    <header class="arrival-head"><div class="arrival-actions"></div>
      <img class="arrival-mark" src="/admetos-mark-96.png" width="48" height="48" alt="Admetos">
      <div class="arrival-provider" hidden></div>
    </header>
    <main id="scene">${content}</main>
    <div id="issue" role="alert" hidden></div>
  </div></div>
  <div class="vista wide" aria-hidden="true"></div>
</div>
</body></html>`;
  return new Response(page.toString(), {
    status: options.error ? 400 : 200,
    headers: { ...privateHeaders, "Content-Type": "text/html;charset=utf-8", "Referrer-Policy": "same-origin",
      "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; media-src 'self'; img-src 'self' data: blob:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
    },
  });
}
