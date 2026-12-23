// Run from platform/company after make.sh preview.
import {
  readFileSync as read,
  writeFileSync as write,
  mkdirSync,
} from "node:fs";
import { resolve, extname, dirname } from "node:path";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";
const out = resolve(process.argv[2] || "owner-preview/worker/index.js");
const bundle = await build({
  entryPoints: ["account/view.tsx"],
  bundle: true,
  write: false,
  loader: { ".glsl": "text" },
  target: ["safari16", "chrome110"],
  jsx: "automatic",
  minify: true,
  keepNames: true,
  legalComments: "inline",
  tsconfig: "tsconfig.json",
});
const types = {
  ".css": "text/css",
  ".js": "text/javascript",
  ".html": "text/html; charset=utf-8",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".txt": "text/plain",
};
const assets = {};
function include(name, body) {
  const type = types[extname(name)];
  if (!type) throw Error(name);
  assets[name] = [type, gzipSync(body, { level: 9 }).toString("base64")];
}
for (const name of [
  "Bklit-LICENSE.txt",
  "Inter-LICENSE.txt",
  "account-v1.css",
  "admetos-prism-v4.js",
  "admetos-v4.css",
  "admetos.png",
  "chart.css",
  "cloudflare.svg",
  "company.css",
  "company.js",
  "discord.svg",
  "dropbox.svg",
  "entry.html",
  "example.js",
  "field-v3.webp",
  "field-wide-v3.webp",
  "figma.svg",
  "foundation.css",
  "github.svg",
  "gitlab.svg",
  "gmail.svg",
  "googlecalendar.svg",
  "googledrive.svg",
  "googlemeet.svg",
  "home-1280.webp",
  "home-390.webp",
  "index.html",
  "inter.woff2",
  "jira.svg",
  "linear.svg",
  "logo-orb-v4.js",
  "microsoft.svg",
  "microsoftteams.svg",
  "notion.svg",
  "slack.svg",
  "squircle-LICENSE.txt",
  "stripe.svg",
  "telegram.svg",
  "trello.svg",
  "vercel.svg",
  "youtube.svg",
  "zoom.svg",
])
  include(name, read("preview/" + name));
include(
  "account.html",
  read("example/index.html", "utf8")
    .replace(
      '<script defer data-company-preview src="example.js"></script>',
      '<link rel="stylesheet" href="account.css"/>',
    )
    .replace('src="company.js"', 'src="account.js"'),
);
include("account.js", bundle.outputFiles[0].contents);
include("account.css", read("account/account.css"));
include("poggle.png", read("account/poggle.png"));
mkdirSync(dirname(out), { recursive: true });
write(
  out,
  read("account/server.mjs", "utf8").replace("/* ASSETS */ {}", () =>
    JSON.stringify(assets),
  ),
);
console.log("Packaged", Object.keys(assets).length, "UI assets");
