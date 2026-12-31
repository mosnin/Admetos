/**
 * Apollo Design for Candor. Native Orbit controls for nonce-only, script-free
 * pages. Local system fonts keep the reviewer portal free of third-party calls.
 * Checklist adapted for saved state from Bencho (MIT © 2026 Lorenzo Cabra).
 * See ../../web/src/apollo/bencho/LICENSE.txt for the full license.
 */
const CONTROLS = `
* { box-sizing:border-box }
body,h1,h2,h3,p,ul,ol,figure,dd,dl { margin:0 }
html { -webkit-text-size-adjust:100%; text-size-adjust:100%; -webkit-font-smoothing:antialiased }
body {
  background:var(--orbit-page);color:var(--orbit-ink);font:420 15px/1.56 var(--orbit-sans);
  letter-spacing:-.012em;overflow-wrap:anywhere;min-height:100svh
}
:where(div,form,section,aside,li,main,header,nav,fieldset,details) { min-width:0 }
main { outline:none }
button,input,select,textarea { font:inherit;color:inherit;letter-spacing:inherit;min-width:0;max-width:100% }
a { color:var(--orbit-accent);text-underline-offset:3px;text-decoration:none;font-weight:510 }
a:hover { text-decoration:underline }
:focus-visible { outline:2px solid var(--orbit-accent);outline-offset:4px }
:target { scroll-margin-block:32px }
::selection { background:var(--orbit-ink);color:var(--orbit-page) }
button,label:has(input:is([type=checkbox],[type=radio])),summary { cursor:pointer }
button:disabled { cursor:default;opacity:.5 }
h1,h2,h3 { font-family:var(--orbit-display);line-height:1.15;text-wrap:balance }
h1 { font-size:clamp(34px,4vw,50px);letter-spacing:-.056em;font-weight:590;line-height:1.08;margin:0 0 28px }
h2 { font-size:clamp(20px,2.2vw,24px);font-weight:575;letter-spacing:-.039em;margin:0 0 16px }
h3 { font-size:17px;letter-spacing:-.026em;font-weight:555;margin-bottom:9px }
b,strong,summary { font-weight:550 }
small, .muted { color:var(--orbit-secondary);font-weight:410;letter-spacing:-.007em }
small { font-size:13px }
.muted { font-size:14px }
code,pre { font:430 13px/1.48 var(--orbit-mono);white-space:pre-wrap;overflow-wrap:anywhere }
code { user-select:all }
ul,ol { list-style:none;padding:0 }
li+li { border-top:1px solid var(--orbit-line) }
li { padding-block:12px }
summary::marker { color:var(--orbit-secondary);font-size:.85em }
summary:hover { color:var(--orbit-accent) }
details[open]>summary { margin-bottom:12px }
p { max-width:79ch }
p+p, :where(p,table,details,dl,h1,pre)+:where(form:not(.inline),details,ul,p,pre), form+p, table+p, form + details, label + p, p + button, form+form:not(.inline) { margin-top:14px }
a.action,button {
  display:inline-flex;gap:8px;align-items:center;justify-content:center;min-height:42px;line-height:1.3;
  background:var(--orbit-action);border:1px solid transparent;color:var(--orbit-contrast);
  text-decoration:none;border-radius:var(--orbit-button-radius);padding:10px 19px;text-align:center;
  font-size:14px;font-weight:545;transition:background 120ms cubic-bezier(0,0,.2,1)
}
a.action:hover,button:hover { background:color-mix(in srgb,var(--orbit-action) 86%,var(--orbit-contrast)) }
button:active,a.action:active { box-shadow:0 0 0 3px var(--orbit-line) }
label { display:block;font-size:14px;font-weight:505;line-height:1.46 }
label + label, label + button, fieldset + button, :is(p,ul)+label { margin-top:16px }
label:has(input:is([type=radio],[type=checkbox])) { display:flex;gap:10px;align-items:flex-start;font-weight:455 }
input:is([type=checkbox],[type=radio]) { accent-color:var(--orbit-accent);width:18px;height:18px;flex-shrink:0;margin:1px 0 0 }
input:not([type=checkbox],[type=radio],[type=hidden]), select, textarea {
  display:block;border-radius:var(--orbit-control-radius);background:var(--orbit-page);
  border:1px solid var(--orbit-edge);padding:10px 13px;width:100%;min-height:44px;
  font-size:15px;line-height:1.52;font-weight:420;margin:7px 0 0
}
:where(input,select,textarea):focus-visible { outline-offset:0 }
textarea { resize:vertical;min-height:80px }
fieldset { padding:0;border:none;margin:0 }
legend { padding:0;font-size:17px;line-height:1.32;font-weight:560;letter-spacing:-.03em;margin-bottom:16px }
.skip { position:fixed;z-index:10;top:16px;left:18px;background:var(--orbit-action);color:var(--orbit-contrast);padding:10px 16px;border-radius:99px;transform:translateY(-160%) }
.skip:focus-visible { transform:none }
@media (max-width:720px) {
  input:not([type=checkbox],[type=radio],[type=hidden]),select,textarea { font-size:16px }
}
@media (prefers-reduced-motion:reduce) { *,*::after,*::before { transition:none!important;animation:none!important } }
`;

export const MEMBER_CSS = CONTROLS + `
:root {
  color-scheme:light dark;
  --orbit-sans:-apple-system,BlinkMacSystemFont,"SF Pro Text",Inter,system-ui,sans-serif;
  --orbit-display:-apple-system,BlinkMacSystemFont,"SF Pro Display",Inter,system-ui,sans-serif;
  --orbit-mono:GeistMono,ui-monospace,SFMono-Regular,Consolas,monospace;
  --orbit-ink:light-dark(#000,#fff);--orbit-contrast:light-dark(#fff,#000);
  --orbit-secondary:light-dark(rgb(60 60 67 / .76),rgb(235 235 245 / .72));
  --orbit-page:light-dark(#fff,#000);--orbit-card:light-dark(#fff,#1c1c1e);
  --orbit-soft:light-dark(oklch(.967 .003 264.542),rgb(235 235 245 / .09));
  --orbit-line:light-dark(rgb(60 60 67 / .136),rgb(235 235 245 / .15));
  --orbit-edge:light-dark(rgb(60 60 67 / .25),rgb(235 235 245 / .28));
  --orbit-accent:light-dark(oklch(.511 .262 276.966),oklch(.785 .115 274.713));
  --orbit-action:var(--orbit-ink);
  --orbit-tint:color-mix(in srgb,var(--orbit-accent) 9%,transparent);
  --orbit-danger:light-dark(oklch(.505 .213 27.518),oklch(.808 .114 19.571));
  --orbit-success:light-dark(oklch(.508 .118 165.612),oklch(.845 .143 164.978));
  --orbit-warning:light-dark(oklch(.473 .137 46.201),oklch(.879 .169 91.605));
  --orbit-control-radius:14px;--orbit-button-radius:999px;
  --pad:clamp(19px,2.5vw,30px);--width:min(100% - 2 * var(--pad),1140px)
}
.app-header { border-bottom:1px solid var(--orbit-line) }
.app-head,.app-header nav,.workspace main { width:var(--width);margin-inline:auto }
.app-head { display:flex;align-items:center;justify-content:space-between;gap:14px;padding-block:18px }
.candor-brand,.identity { display:flex;align-items:center;gap:10px }
.candor-brand,.candor-brand:hover { font:630 22px/1 var(--orbit-display);letter-spacing:-.052em;color:var(--orbit-ink);text-decoration:none }
.seal {
  width:32px;aspect-ratio:1;display:inline-block;position:relative;background:
    radial-gradient(90% 100% at 95% 88%,#54dec6,transparent),
    radial-gradient(90% 100% at 15% 0%,#d5c6ff,transparent),linear-gradient(145deg,#3729b9,#4564ff);
  border-radius:31%;box-shadow:inset 0 0 0 1px #13142610
}
.seal::before,.seal::after { content:"";position:absolute;inset:20% 24% 26%;border:1.5px solid #fff;border-radius:38% 38% 50% 50%;rotate:-12deg }
.seal::after { inset:26% 24% 20%;rotate:12deg }
.identity { font-size:13px;gap:20px }
.who small { text-transform:capitalize;display:inline-block;margin-left:5px }
.app-header nav { display:flex;gap:24px;overflow-x:auto;scrollbar-width:thin;padding:4px 2px 0 }
.app-header nav a { white-space:nowrap;padding:12px 1px 14px;font-size:14px;color:var(--orbit-secondary);border-bottom:2px solid transparent }
.app-header nav a:is(:hover,[aria-current=page]) { border-color:var(--orbit-ink);color:var(--orbit-ink);text-decoration:none }
.app-header nav a:focus-visible { outline-offset:-2px }
.workspace main { padding-block:clamp(34px,4.8vw,62px) 94px }
.entry { display:grid;place-items:center;padding:24px;background:radial-gradient(ellipse at 105% 10%,var(--orbit-tint),transparent 60%),var(--orbit-page) }
.entry main { width:min(100%,500px) }
.entry .seal { width:60px;margin-bottom:36px }
.entry h1 { margin-bottom:16px }
.entry p { color:var(--orbit-secondary);font-size:17px;letter-spacing:-.02em }
.entry p+p { margin-top:24px }
.entry a { font-weight:530 }
.workspace-heading { display:flex;align-items:flex-end;justify-content:space-between;gap:20px;flex-wrap:wrap;margin-bottom:32px }
.workspace-heading h1 { margin:8px 0 0 }
.eyebrow { font-size:14px;font-weight:515;color:var(--orbit-secondary) }
section,aside.ledger { background:var(--orbit-card);border:1px solid var(--orbit-line);border-radius:24px;padding:var(--pad);margin:20px 0 }
section > :where(p,ul,table,form,details)+:where(h2,h3) { margin-top:24px }
.card { border:1px solid var(--orbit-line);border-radius:19px;padding:calc(.8 * var(--pad));margin:14px 0 }
.card:target,section:target,tr:target { box-shadow:0 0 0 2px var(--orbit-accent) }
.card p:has(q) { padding:16px 20px;border-radius:14px;background:var(--orbit-soft);white-space:pre-wrap;font-size:15px }
.actions { display:flex;gap:14px 20px;align-items:center;flex-wrap:wrap;margin-top:20px;font-size:14px }
.actions a { display:inline-flex }
form.inline { display:inline-block }
form.inline button, .action[data-variant=outline] { padding:8px 15px;min-height:36px;line-height:1.3;background:transparent;border:1px solid var(--orbit-edge);color:var(--orbit-ink) }
form.inline button:hover,.action[data-variant=outline]:hover { background:var(--orbit-soft) }
form.inline button { font-size:13px }
form:is([action$="/revoke"],[action$="/withdraw"],[action$="/rollback"],:has(input[name="decision"][value="deny"])) button { background:var(--orbit-card);color:var(--orbit-danger);border-color:color-mix(in srgb,var(--orbit-danger) 40%,transparent) }
form:is([action$="/revoke"],[action$="/withdraw"],[action$="/rollback"],:has(input[name="decision"][value="deny"])) button:hover { background:color-mix(in srgb,var(--orbit-danger) 11%,transparent) }
.workspace form:not(.editor,.inline) { max-width:740px }
input[type=file]::file-selector-button { margin-right:14px;background:var(--orbit-soft);color:var(--orbit-ink);font:510 14px var(--orbit-sans);padding:8px 16px;border:0;border-radius:99px;cursor:pointer }
input:is([type=number],[type=date]) { max-width:265px }
select { max-width:420px }
select,option { text-overflow:ellipsis }
dl { display:grid;grid-template-columns:minmax(90px,26%) minmax(0,1fr);gap:14px 24px;align-items:baseline }
dt { color:var(--orbit-secondary);font-size:14px }
dd { font-weight:510;overflow-wrap:anywhere }
pre { padding:16px 18px;border-radius:16px;background:var(--orbit-soft);max-width:100%;overflow:auto }
.notice,.error { color:var(--orbit-success);background:color-mix(in srgb,currentColor 9%,transparent);border-radius:15px;padding:15px 18px;margin:0 0 24px;max-width:none;font-size:14px;font-weight:515 }
.error,.bad { color:var(--orbit-danger) }
.ok { color:var(--orbit-success) }
.pill,.who small { font-size:12px;font-weight:500;line-height:1.4;border-radius:999px;padding:4px 10px;background:var(--orbit-soft);white-space:nowrap }
.pill[data-state=active] { color:var(--orbit-success);background:color-mix(in srgb,currentColor 10%,transparent) }
.pill[data-state=needs_confirmation] { color:var(--orbit-warning);background:color-mix(in srgb,currentColor 10%,transparent) }
.workspace>.skip { position:absolute }
.inbox { display:grid;grid-template-columns:repeat(4,minmax(0,1fr));padding:0;margin:0 0 24px }
.inbox a { display:grid;justify-items:start;gap:18px;padding:var(--pad);color:var(--orbit-ink);border-radius:inherit }
.inbox a+a { border-left:1px solid var(--orbit-line);border-top-left-radius:0;border-bottom-left-radius:0 }
.inbox a:not(:last-child) { border-top-right-radius:0;border-bottom-right-radius:0 }
.inbox a:hover,.check-row:hover { text-decoration:none;background:var(--orbit-soft) }
.inbox strong { display:inline-flex;align-items:center;gap:9px;font-weight:525 }
.inbox a[data-pending] strong::before { content:"";width:7px;height:7px;flex:0 0 auto;border-radius:50%;background:var(--orbit-accent) }
.inbox a span { font-size:clamp(38px,4vw,56px);font-variant-numeric:tabular-nums;letter-spacing:-.05em;font-weight:525;line-height:1 }
.inbox a:hover small { color:var(--orbit-accent) }
.workspace-columns { display:grid;grid-template-columns:minmax(0,1.3fr) minmax(0,1fr);gap:24px }
.workspace-columns :is(section,aside) { margin:0 }
.checklist li { padding:0 }
.check-row { display:flex;align-items:center;gap:14px;margin:0 -11px;padding:16px 11px;color:var(--orbit-ink);border-radius:15px }
.check-row small { display:block;margin-top:3px }
.check-row>span:last-child { margin-left:auto;color:var(--orbit-secondary) }
.check { flex:0 0 20px;aspect-ratio:1;display:grid;place-items:center;border:1.5px solid var(--orbit-edge);border-radius:6px;line-height:1 }
.check[data-checked] { background:var(--orbit-action);color:var(--orbit-contrast);font-size:14px;border-color:transparent }
.ledger {
  position:relative;isolation:isolate;overflow:hidden;display:flex;align-items:flex-start;flex-direction:column;justify-content:flex-end;
  background-image:radial-gradient(ellipse at 6% -5%,light-dark(#eee7ff,#211e3c),transparent 70%),radial-gradient(ellipse at 93% 10%,light-dark(#cdf3ff,#173943),transparent 60%) !important
}
.ledger p { color:var(--orbit-secondary);max-width:43ch }
.ledger .actions { margin-top:24px }
.evidence-stack { position:relative;width:100%;height:110px;margin-bottom:18px }
.evidence-stack i { position:absolute;top:3px;right:14%;width:86px;height:104px;rotate:-12deg;background:linear-gradient(150deg,#ffffffa1,#b6baffb0);border-radius:15px;box-shadow:0 8px 24px #02086412,inset 0 0 0 1px #ffffffe0 }
.evidence-stack i:nth-child(2) { translate:22px 2px;rotate:3deg;background:linear-gradient(120deg,#ffffff7a,#b4eef2) }
.evidence-stack i:last-child { translate:45px 9px;rotate:16deg;background:linear-gradient(120deg,#ffffffcf,#ffffff60);backdrop-filter:blur(6px) }
.evidence-stack i:last-child::before { content:"";position:absolute;inset:20px 18px auto;height:4px;border-radius:8px;background:#43498c55;box-shadow:0px 11px #43498c33,0px 22px #43498c33,0px 33px #43498c33 }
.evidence-stack i:last-child::after { content:"✓";position:absolute;right:15px;bottom:10px;border-radius:50%;color:#fff;background:#258663;display:grid;place-items:center;font-size:15px;width:25px;height:25px }
.filters { display:flex;gap:4px;padding:4px;max-width:100%;width:fit-content;background:var(--orbit-soft);border-radius:999px;overflow:auto;scrollbar-width:thin }
.filters a { padding:8px 15px;font-size:13px;white-space:nowrap;color:var(--orbit-secondary);border-radius:999px }
.filters a:is(:hover,[aria-current=page]) { color:var(--orbit-ink);text-decoration:none }
.filters a[aria-current=page] { background:var(--orbit-card);box-shadow:0 0 0 1px var(--orbit-line),0 1px 4px #0001 }
.filters a:focus-visible { outline-offset:-1px }
table { display:block;max-width:100%;overflow-x:auto;border-collapse:collapse;text-align:left;scrollbar-width:thin }
table:has(thead) { display:table;table-layout:fixed;width:100%;max-width:none }
table:not(:has(thead)) tbody { display:table;width:100%;table-layout:auto }
table.files th:first-child { width:44% }
th,td { text-align:left;vertical-align:middle;padding:16px 10px;font-size:14px;border-bottom:1px solid var(--orbit-line) }
th:first-child,td:first-child { padding-left:0 }
th:last-child,td:last-child { padding-right:0 }
th { font-weight:510;color:var(--orbit-secondary);font-size:13px }
tbody tr:last-child td { border-bottom:none }
td details { font-size:13px;color:var(--orbit-secondary);margin-top:5px }
td small { display:block }
td form.inline { margin-bottom:5px }
.files td:first-child a { font-weight:550;font-size:15px;color:var(--orbit-ink) }
.files td summary { font-size:12px;font-weight:450 }
td code { font-size:12px }
@media (max-width:900px) {
  .app-header nav { gap:18px }
  .inbox { grid-template-columns:repeat(2,minmax(0,1fr)) }
  .inbox a { gap:12px }
  .inbox a:nth-child(2) { border-top-right-radius:24px }
  .inbox a:nth-child(3) { border-left:none;border-bottom-left-radius:24px }
  .inbox a:nth-child(n+3) { border-top:1px solid var(--orbit-line) }
  .workspace-columns { grid-template-columns:minmax(0,1fr);gap:20px }
  table:has(thead):not(.files) { display:block;overflow:auto;width:100%;table-layout:auto }
  table:not(.files) :is(th,td) { min-width:128px;max-width:330px }
}
@media (max-width:680px) {
  .who { text-align:end }
  .who small { display:none }
  .identity { gap:10px }
  .app-head { padding-block:14px }
  .app-head .inline { flex-shrink:0 }
  .app-head .inline button { padding-inline:12px }
  .app-header nav { width:100%;padding-inline:var(--pad) }
  .inbox a { padding:17px }
  .inbox a strong { font-size:14px }
  .inbox small { font-size:12px }
  .workspace-heading { align-items:flex-start;flex-direction:column;gap:18px }
  .workspace main { max-width:100% }
  table.files,table.files:has(thead),table.files tbody,table.files tr { display:block }
  table.files thead { position:absolute;width:1px;height:1px;clip-path:inset(50%);overflow:hidden }
  table.files tbody td { display:flex;align-items:center;justify-content:space-between;gap:16px;padding:6px 0;border:0 }
  table.files tbody td:first-child { display:block;padding-bottom:11px }
  table.files tbody td[data-label]::before { content:attr(data-label);color:var(--orbit-secondary);font-size:13px }
  table.files tbody tr { padding:14px 0 }
  table.files tbody tr+tr { border-top:1px solid var(--orbit-line) }
  .pill { white-space:normal }
  .workspace .action, .workspace form:not(.inline) button { min-height:44px }
  .ledger .actions { display:grid;gap:12px }
}
@media (max-width:400px) {
  .identity { max-width:52% }
  .identity .who { font-size:12px }
  .inbox a strong { font-size:13px }
}
.section-heading { display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px 16px;margin-bottom:24px }
.section-heading h2 { margin:0 }
.composition { display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr);gap:34px }
.composition .sections,.listing { margin-block:28px }
.sections legend { margin-bottom:6px }
.content-section { margin-top:18px;background:var(--orbit-soft);padding:20px;border-radius:19px }
.content-section:has(input[type=checkbox]:checked) :is(input[type=text],textarea) { color:var(--orbit-secondary);text-decoration:line-through }
@supports selector(div:has(input:placeholder-shown)) {
  .content-section[data-new]:has(input:placeholder-shown):has(textarea:placeholder-shown)
    +.content-section[data-new]:has(input:placeholder-shown):has(textarea:placeholder-shown) { display:none }
}
.listing ul { margin-top:12px;max-height:520px;overflow:auto }
.listing li { padding:8px 0 }
.listing label { background:transparent;border:1px solid transparent;border-radius:12px;padding:11px;gap:13px }
.listing label:hover { background:var(--orbit-soft) }
.listing label:has(input:checked) { background:var(--orbit-tint);border-color:color-mix(in srgb,var(--orbit-accent) 30%,transparent) }
.listing small { display:block;margin-top:3px }
.palette { border:1px solid var(--orbit-line);padding:17px;border-radius:17px }
.palette summary small { margin-left:8px }
.palette .swatches,.pair { display:grid;gap:14px;grid-template-columns:repeat(2,minmax(0,1fr));margin-top:20px }
.palette label { margin:0 }
.swatches label { display:flex;align-items:center;gap:9px;font-weight:445 }
.swatches input[type=color]:not([type=hidden]) { appearance:none;border-radius:12px;padding:3px 5px;min-height:38px;width:38px;height:38px;cursor:pointer;flex-shrink:0;margin:0 }
.swatches input::-webkit-color-swatch-wrapper { padding:0 }
.swatches input::-webkit-color-swatch { border:0;border-radius:8px }
@media (max-width:860px) {
  .composition { grid-template-columns:minmax(0,1fr) }
  .content-section { padding:15px }
}
@media (max-width:470px) {
  .palette .swatches,.pair { grid-template-columns:minmax(0,1fr) }
}
`;

// Explicit, validated tenant tokens are the only overrides for trust pages.
// No CSS strings from a reviewer, proposal or query are accepted.
export const PORTAL_CSS = CONTROLS + `
:root {
  --orbit-ink:var(--cnd-text);--orbit-secondary:var(--cnd-muted);
  --orbit-page:var(--cnd-bg);--orbit-card:var(--cnd-surface);
  --orbit-sans:var(--cnd-font);--orbit-display:var(--cnd-font);--orbit-mono:ui-monospace,monospace;
  --orbit-line:color-mix(in srgb,var(--cnd-text) 14%,transparent);
  --orbit-edge:color-mix(in srgb,var(--cnd-text) 27%,transparent);
  --orbit-accent:var(--cnd-primary);--orbit-action:var(--cnd-primary);--orbit-contrast:var(--cnd-on-primary);
  --orbit-button-radius:calc(2.5 * var(--cnd-radius));--orbit-control-radius:min(14px,var(--cnd-radius));
  --measure:min(100% - 40px,820px);--pad:clamp(18px,3.4vw,calc(var(--cnd-pad)*2.2))
}
main,footer { width:var(--measure);margin-inline:auto }
main { padding-block:clamp(44px,6vw,90px) 30px }
footer { padding-block:24px 70px;border-top:1px solid var(--orbit-line);font-size:14px }
header:has(.company) { display:flex;flex-direction:column;align-items:flex-start;gap:15px;margin-bottom:calc(var(--cnd-pad) * 2.5) }
header:has(.company) h1 { font-weight:580;line-height:1.03;font-size:clamp(39px,5.5vw,69px);margin:0 }
header .company { order:-1;display:inline-flex;align-items:center;gap:12px;font-size:17px;font-weight:575;letter-spacing:-.025em }
header .company::before { content:"";width:22px;aspect-ratio:1;flex-shrink:0;border-radius:min(8px,var(--cnd-radius));background:linear-gradient(145deg,var(--cnd-primary),var(--cnd-accent)) }
header .muted { font-size:17px;margin-top:0 }
section { border-radius:var(--cnd-radius);margin-bottom:calc(var(--cnd-pad)*1.45);padding:var(--pad);border:1px solid var(--orbit-line) }
section:nth-last-of-type(1),section.mine { background:var(--cnd-surface);border-color:transparent }
section:has(form) { background:var(--cnd-surface) }
section:has(form) h2 { margin-bottom:20px }
section li:last-child { padding-bottom:0 }
section li:first-child { padding-top:0 }
section li:has(input[type=checkbox]) { padding:0;border:none }
section li label:has(input[type=checkbox]) {
  border:1px solid var(--orbit-line);padding:13px 15px;border-radius:var(--orbit-control-radius);margin-bottom:8px;
  background:var(--cnd-bg);color:var(--cnd-text)
}
section li label:has(input[type=checkbox]:checked) { border-color:var(--cnd-primary);background:color-mix(in srgb,var(--cnd-primary) 7%,var(--cnd-bg)) }
main:not(:has(.company,.doc)) { max-width:620px }
main:not(:has(.company)) h1 { font-size:clamp(30px,3.9vw,43px);margin:28px 0 16px }
main:not(:has(.company)) form { margin-top:26px }
main:has(.doc) { width:min(100% - 40px,1180px) }
iframe.doc { width:100%;height:78svh;min-height:420px;margin-top:26px;border:1px solid var(--orbit-line);border-radius:var(--cnd-radius) }
.nda { max-height:50svh;overflow:auto;background:var(--orbit-card);border-radius:var(--cnd-radius);padding:var(--pad);margin-top:22px }
input[name=code]:not([type=hidden]) { font:530 24px/1.4 ui-monospace,monospace;letter-spacing:.55em;font-variant-numeric:tabular-nums;max-width:280px;text-align:center }
.preview-banner { display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:8px 16px;background:var(--cnd-surface);padding:14px 24px;font-size:14px;border-bottom:1px solid var(--orbit-line) }
.preview-banner span { font-weight:555 }
.preview-banner p { margin:0 }
@media (min-width:940px) {
  body:is([data-layout=split],[data-layout=sidebar]) { --measure:min(100% - 80px,1120px) }
  [data-layout=split] main:has(.company) { display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:20px }
  [data-layout=split] main:has(.company) header { grid-column:1/-1 }
  [data-layout=split] section { margin:0 }
  [data-layout=sidebar] main:has(.company) { display:grid;grid-template-columns:minmax(0, .8fr) minmax(0,1.4fr);column-gap:40px;align-items:start }
  [data-layout=sidebar] main:has(.company) header { grid-row:span 36 }
  [data-layout=sidebar] main:has(.company) section { grid-column:2 }
  [data-layout=sidebar] header:has(.company) h1 { font-size:clamp(36px,4vw,53px) }
}
@media (max-width:520px) {
  .plain .muted { min-width:0 }
  section label:has(input[type=checkbox]) { font-size:14px;gap:8px }
  main:not(:has(.doc)) button { width:100% }
}
`;
