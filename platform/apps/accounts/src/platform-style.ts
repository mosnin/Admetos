// Ingot token names, Auton proportions, Admetos account controls. Same origin assets only.
export const platformStyle = `
@font-face{font-family:Geist;font-weight:100 900;font-display:swap;src:url(/assets/geist-latin.woff2) format("woff2")}
body.platform{
 --fu-page:#fafafa;--fu-surface:#fff;--fu-line:#e6e6e7;--fu-ink:#19191b;--fu-muted:#626268;--fu-accent:#2563eb;
 --fu-accent-soft:#edf5ff;--fu-hover:#f5f6f8;--ui-ink:var(--fu-ink);--ui-ink-2:var(--fu-muted);
 --ui-line:var(--fu-line);--ui-hover:var(--fu-hover);--ui-surface:var(--fu-surface);--ui-accent:var(--fu-accent);
 --ui-r-surface:18px;--ui-r-control:9px;--ui-primary:var(--fu-accent);--ui-on-primary:white;
 font:14px/1.45 Geist,system-ui,sans-serif;margin:0;display:grid;grid-template-columns:232px minmax(0,1fr);
 min-height:100vh;min-height:100dvh;background:var(--fu-page);color:var(--fu-ink);letter-spacing:-.015em
}
.platform *{box-sizing:border-box}
.platform :is(a,button,input,select):focus-visible{outline:2px solid var(--fu-accent);outline-offset:3px}
.platform a{color:inherit;text-decoration:none}
.platform button,.platform select,.platform input{font:inherit}
.platform .skip{position:absolute;left:-100vw}
.platform .skip:focus{top:8px;left:8px;background:var(--fu-surface);z-index:3;padding:8px}
.platform aside{display:flex;flex-direction:column;position:sticky;top:0;height:100dvh;min-width:0;overflow:auto}
.platform .wordmark,.platform .bar{height:60px;min-height:60px;display:flex;align-items:center;padding:0 20px;gap:9px;border-bottom:1px solid var(--fu-line)}
.platform .wordmark{font-size:20px;letter-spacing:-.055em;font-weight:530}
.platform nav,.platform .exit{padding:0 14px}
.platform .exit{margin:auto 0 18px}
.platform nav>span{display:block;font-size:11px;text-transform:uppercase;letter-spacing:.115em;color:var(--fu-muted);margin:24px 8px 8px}
.platform nav a,.platform .exit button,.platform .bar a{display:flex;align-items:center;gap:10px;min-height:39px;padding:7px 10px;border:1px solid transparent;background:none;cursor:pointer;color:var(--fu-muted);border-radius:9px;white-space:nowrap}
.platform nav a:hover,.platform .exit button:hover,.platform .bar a:hover{background:var(--fu-hover);color:var(--fu-ink)}
.platform nav [aria-current],.platform .bar a{border-color:var(--fu-line);background:var(--fu-surface);color:var(--fu-ink);box-shadow:0 1px 3px #00000006}
.platform main{background:var(--fu-surface);min-width:0;border-left:1px solid var(--fu-line)}
.platform .bar{justify-content:space-between;background:var(--fu-page);font-size:14px}
.platform .bar b{color:var(--fu-muted);margin:0 6px;font-weight:400}
.platform .bar a{border-radius:30px;min-height:32px;padding:5px 11px;font-size:13px}
.platform .ui-view{width:100%;max-width:1480px;margin:auto;font-size:14px;overflow-wrap:anywhere;padding-bottom:40px}
.platform .ui-vh{padding:24px 26px;gap:16px}
.platform .ui-vh-text{display:grid;gap:6px;flex:1 1 420px}
.platform .ui-vt{font-size:26px;letter-spacing:-.044em;font-weight:510;line-height:1.15;margin:0}
.platform .ui-vs{font-size:14px;margin:0;line-height:1.55;color:var(--fu-muted)}
.platform .ui-tools{display:block;margin:0}
.platform .ui-kpis{grid-template-columns:repeat(4,minmax(0,1fr));border-top:1px solid var(--fu-line)}
.platform .ui-kpi{padding:19px 24px;display:grid;gap:13px;min-width:0;border-inline-start:none;border-right:1px solid var(--fu-line)}
.platform .ui-kpi:last-child{border-right:0}
.platform .ui-kpi dt{font-size:13px;letter-spacing:0;text-transform:none}
.platform .ui-kpi dd{display:grid;gap:14px;margin:0}
.platform .ui-kpi-v{font:450 30px/1.1 Geist,system-ui,sans-serif;letter-spacing:-.05em}
.platform .ui-kpi small{padding-top:9px;border-top:1px solid var(--fu-line)}
.platform .ui-stack{padding:24px 26px;gap:26px;grid-template-columns:minmax(0,1fr)}
.platform .ui-panel-h{font-size:16px;letter-spacing:-.025em;font-weight:500;line-height:1.5;margin:0 0 10px}
.platform .ui-card{box-shadow:none;border:1px solid var(--fu-line);border-radius:18px;overflow:hidden}
.platform .ui-row{padding:13px 17px;min-height:65px;gap:12px}
.platform .ui-row-link{font-size:14px;font-weight:510;color:var(--fu-ink)}
.platform .ui-row-meta{font-size:13px;margin-top:3px}
.platform .ui-state{font-size:12px;display:inline-flex;border-radius:99px;border:1px solid color-mix(in srgb,currentColor 14%,transparent);padding:2px 9px;background:color-mix(in srgb,currentColor 6%,transparent)}
.platform .ui-state[data-tone=accent]{background:var(--fu-accent-soft);color:var(--fu-accent)}
.platform .ui-foot,.platform .ui-card>.ui-form-row{padding:17px}
.platform .ui-form-row .ui-field{max-width:none;min-width:0}
.platform .ui-input,.platform .ui-select{min-height:39px;max-width:100%;font-size:14px}
.platform .ui-view .ui-btn[data-primary]{background:linear-gradient(#337cf6,#1e61e6);border:1px solid #2468ed;color:white;box-shadow:inset 0 1px 2px #ffffff64,0 1px 3px #1452b729;min-height:38px;padding:8px 14px;border-radius:10px;font-size:14px}
.platform .ui-view .ui-btn[data-primary]:hover{filter:brightness(.94)}
.platform .ui-crumb,.platform .ui-row-act a,.platform .ui-foot a{color:var(--fu-accent)}
.platform .ui-view a:hover{text-decoration:underline}
.platform .ui-callout{margin:14px;line-height:1.55}
.platform .ui-facts dd{overflow-wrap:anywhere}
.platform .ui-tl{padding:16px}
@media(prefers-color-scheme:dark){body.platform{--fu-page:#151619;--fu-surface:#1c1d21;--fu-line:#33353b;--fu-hover:#262930;--fu-ink:#fafafc;--fu-muted:#b1b4bc;--fu-accent:#8bb6ff;--fu-accent-soft:#152947}}
@media(max-width:950px){
 body.platform{display:block}
 .platform aside{position:static;height:auto;overflow:visible}
 .platform .wordmark{height:52px;min-height:52px;border:none;font-size:18px;padding:0 16px}
 .platform .exit{position:absolute;top:7px;right:12px;margin:0;padding:0}
 .platform nav{display:flex;flex-wrap:wrap;gap:3px;padding:0 12px 12px}
 .platform nav a{font-size:13px;gap:6px;min-height:38px}
 .platform .bar,.platform nav>span{display:none}
 .platform main{border:0;border-top:1px solid var(--fu-line)}
 .platform .ui-stack,.platform .ui-vh{padding:18px 16px}
 .platform .ui-kpi{padding:15px}
}
@media(max-width:660px){
 .platform .ui-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}
 .platform .ui-kpi:nth-child(even){border-right:none}
 .platform .ui-kpi:nth-child(-n+2){border-bottom:1px solid var(--fu-line)}
 .platform .ui-kpi-v{font-size:26px}
 .platform .ui-row{flex-wrap:wrap;padding:13px;gap:8px}
 .platform .ui-row-main{min-width:0;flex:1 1 155px}
 .platform .ui-row-link,.platform .ui-row-meta,.platform .ui-vs{white-space:normal;text-overflow:clip;overflow-wrap:anywhere}
 .platform .ui-row-act{width:100%}
 .platform .ui-form-row>.ui-field:has(.ui-select){flex:1 1 100%}
 .platform .ui-form-row .ui-btn,.platform .ui-select-wrap{width:100%}
 .platform .ui-input,.platform .ui-select{font-size:16px}
}
`;
