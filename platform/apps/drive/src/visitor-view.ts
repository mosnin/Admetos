import type { Drive } from "./core/context.js";
import { isText, servesInline } from "./sniff.js";
import { randomText } from "./util.js";

const escape = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const style = `
:root{color-scheme:light dark;--bg:#f5f5f7;--surface:#fff;--ink:#18181b;--sub:#565660;--line:#dcdce4;--accent:#4c3de0;--fill:#4c3de0;--soft:#eeedff}
@media(prefers-color-scheme:dark){:root{--bg:#151519;--surface:#202027;--ink:#fafafc;--sub:#c2c2c9;--line:#51515d;--accent:#beb7ff;--soft:#342d56}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;background:var(--bg);color:var(--ink);font:1rem/1.55 system-ui,sans-serif;display:grid;place-items:center;padding:clamp(.8rem,4vw,3rem)}
main{border:1px solid var(--line);border-radius:20px;padding:clamp(1.15rem,6vw,2.5rem);background:var(--surface);width:min(100%,28rem);min-width:0}
header,.row,.tools{display:flex;align-items:center;gap:.8rem;flex-wrap:wrap}
header{font-size:.95rem;font-weight:650;margin-bottom:2rem}
svg{color:var(--accent);background:var(--soft);width:2.5rem;height:2.5rem;padding:.45rem;border-radius:11px}
h1{font-size:clamp(1.38rem,5vw,1.65rem);line-height:1.22;letter-spacing:-.035em;overflow-wrap:anywhere;margin:0}
p{margin:.7rem 0 1.5rem;color:var(--sub)}
a,button,input{font:inherit}a{color:var(--accent);text-underline-offset:.2em}
label,.action,button{font-weight:600;font-size:.94rem}
input{border:1px solid var(--line);padding:.72rem .86rem;border-radius:10px;background:var(--surface);color:inherit;width:100%;margin:.4rem 0 1rem}
input[name=code]{font-size:1.32rem;letter-spacing:.17em;font-variant-numeric:tabular-nums}
.action,button{display:block;text-align:center;color:white;background:var(--fill);border-radius:99px;border:1px solid transparent;padding:.67rem 1.3rem;text-decoration:none;cursor:pointer}
button{width:100%}button:hover,.action:hover{filter:brightness(1.12)}
:focus-visible{outline:3px solid var(--accent);outline-offset:3px}
small{color:var(--sub);display:block;font-size:.88rem;margin-top:1.3rem}
.wide{width:min(100%,60rem)}
.wide header{margin-bottom:1.4rem}
.row,.tools{justify-content:space-between}
.tools button{background:var(--surface);color:var(--ink);border-color:var(--line)}
.frame{border:1px solid var(--line);border-radius:14px;padding:.85rem;margin:1.2rem 0;background:var(--bg);display:grid;place-items:center;grid-template-columns:minmax(0,1fr)}
.frame p{margin:1rem;text-align:center}
img,video,audio{max-width:100%;max-height:60vh;border-radius:6px}
pre{width:100%;margin:0;max-height:55vh;overflow:auto;overflow-wrap:anywhere;white-space:pre-wrap;padding:.65rem;font: .92rem/1.65 ui-monospace,monospace}
.row span{font-size:.9rem;color:var(--sub)}
@media(max-width:32rem){.tools,.tools>*{width:100%}}
`;

function page(title: string, content: string, wide = false) {
  const nonce = randomText(28);
  const header = `<header><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round"><path d="M2 8V6a2 2 0 012-2h5l2 2h9a2 2 0 012 2v3M2 9h14M2 8v10a2 2 0 002 2h6"/><rect x="13" y="14" width="9" height="7" rx="2"/><path d="M15 14v-1a2.5 2.5 0 015 0v1"/></svg>Admetos Files</header>`;
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
 <title>${title} · Admetos Files</title><style nonce="${nonce}">${style}</style></head>
 <body><main${wide ? ' class="wide"' : ""}>${header}${content}</main></body></html>`,
    {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "private, no-store",
        "x-robots-tag": "noindex, nofollow, noarchive",
        // Keep the Origin header on same-origin form submissions. Even an
        // accidental outbound request must not include an invitation path.
        "referrer-policy": "strict-origin",
        "cross-origin-resource-policy": "same-origin",
        "content-security-policy": `default-src 'none'; style-src 'nonce-${nonce}'; img-src 'self'; media-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
      },
    },
  );
}

export function landing(path: string, code: string | null, ended: boolean) {
  if (code)
    return page(
      "Check your email",
      `<h1>Check your email</h1>
 <p>${code === "retry" ? "That code didn’t work. Use the latest code in the window where you requested it." : "If your address matches an active invitation, you’ll receive an eight-digit code. It expires in ten minutes."}</p>
 <form action="${path}" method="post"><input type="hidden" name="action" value="verify">
 <label for="code">Verification code</label>
 <input name="code" id="code" inputmode="numeric" autocomplete="one-time-code" maxlength="8" pattern="[0-9]{8}" required>
 <button>Open file</button></form><small>Wait a minute before you <a href="${path}">request another code</a>.</small>`,
    );
  return page(
    "Guest access",
    `<h1>${ended ? "Visit ended" : "Open a shared file"}</h1><p>${ended ? "Verify your email again to reopen this file." : "Enter the email address on your invitation. We’ll send a one-time code so you can open the file without an account."}</p>
 <form action="${path}" method="post"><input type="hidden" name="action" value="send">
 <label for="email">Invited email address</label><input name="email" id="email" type="email" autocomplete="email" maxlength="254" required>
 <button>Send code</button></form><small>Only request a code if you trust the sender. Never share your code with anyone.</small>`,
  );
}

export async function visitorPreview(
  d: Drive,
  id: string,
  row: { name: string; media_type: string; object_key: string; bytes: number },
  end: number,
) {
  const path = "/visit/" + id,
    src = path + "/content",
    kind = row.media_type;
  let preview = "<p>Download this file to open it on your device.</p>";
  if (servesInline(kind) && kind.startsWith("image/")) preview = `<img src="${src}" alt="${escape(row.name)}">`;
  if (servesInline(kind) && /^(video|audio)\//.test(kind)) {
    const tag = kind.startsWith("audio/") ? "audio" : "video";
    preview = `<${tag} controls preload="metadata" src="${src}" aria-label="Shared ${tag}"></${tag}>`;
  }
  if (isText(kind)) {
    const max = 128 * 1024;
    const blob = row.bytes ? await d.blobs.get(row.object_key, { offset: 0, length: Math.min(max, row.bytes) }) : undefined;
    if (blob)
      preview = `<pre dir="auto" tabindex="0" role="region" aria-label="File preview">${escape(await new Response(blob.body).text())}</pre>${row.bytes > max ? "<small>Showing the first 128 KiB. Download the file to read the rest.</small>" : ""}`;
    if (!row.bytes) preview = "<p>This file is empty.</p>";
  }
  const minutes = Math.max(1, Math.ceil((end - d.now()) / 60000));
  return page(
    "Shared file",
    `<div class="row"><h1><bdi>${escape(row.name)}</bdi></h1><span>${row.bytes.toLocaleString("en-US")} ${row.bytes === 1 ? "byte" : "bytes"}</span></div>
 <div class="frame">${preview}</div>
 <div class="tools"><a class="action" href="${path}/download" download>Download</a>
 <form action="${path}" method="post"><button name="action" value="leave">End visit</button></form></div>
 <small>Viewer access expires in ${minutes} ${minutes === 1 ? "minute" : "minutes"} or when the file changes. End your visit when you finish on a shared device.</small>`,
    true,
  );
}
