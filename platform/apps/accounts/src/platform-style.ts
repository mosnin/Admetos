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
.platform .skip:focus{top:8px;left:8px;background:var(--fu-surface);z-index:12;padding:8px}
.platform .bar{height:60px;display:flex;align-items:center;padding:0 20px;gap:9px;border-bottom:1px solid var(--fu-line)}
.platform .bar a{display:flex;align-items:center;gap:10px;border:1px solid var(--fu-line);background:var(--fu-surface);color:var(--fu-ink)}
.platform .bar a:hover{background:var(--fu-hover)}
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
 .platform .bar{display:none}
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
.platform .space-picker,.platform .focus-agent {display:flex;align-items:center;flex-wrap:wrap;gap:10px;color:var(--fu-muted)}
.platform .space-picker select {flex:1 1 125px;max-width:320px;min-width:0;padding:7px 10px;border:1px solid var(--fu-line);border-radius:8px;background:var(--fu-surface);color:var(--fu-ink);font:inherit}
.platform .ui-seg{max-width:100%;display:flex;overflow:auto;justify-self:start;gap:3px;padding:3px;scrollbar-width:thin}
.platform .ui-seg > *{white-space:nowrap;flex:none;min-height:34px;display:inline-flex;align-items:center;gap:6px;padding-inline:12px}
.platform .product-grid,.platform .mission{display:grid;gap:16px;min-width:0}
.platform .product-grid{grid-template-columns:repeat(auto-fill,minmax(min(100%,276px),1fr))}
.platform .product{display:grid;grid-template-columns:38px minmax(0,1fr) 18px;gap:16px 12px;padding:20px;border-radius:16px;border:1px solid var(--fu-line);background:var(--fu-surface);min-height:148px}
.platform .product:hover{border-color:var(--fu-accent);text-decoration:none;background:var(--fu-page)}
.platform .product-mark{display:grid;place-items:center;background:var(--fu-accent-soft);color:var(--fu-accent);width:38px;height:38px;font-size:18px;font-weight:570;border-radius:12px}
.platform .product-mark[data-kind=Applications]{background:color-mix(in srgb,var(--ui-good) 11%,transparent);color:var(--ui-good)}
.platform .product-mark[data-kind=Infrastructure]{background:color-mix(in srgb,var(--ui-s2) 12%,transparent);color:var(--ui-s2)}
.platform .product strong{color:var(--fu-ink);display:block;font-weight:550;font-size:16px;letter-spacing:-.025em;margin-bottom:4px}
.platform .product-info>span,.platform .product-go,.platform .product-meta{color:var(--fu-muted);font-size:13px;line-height:1.55}
.platform .product-go{display:flex;align-items:flex-start;padding-top:4px}
.platform .product-meta{grid-column:2/4;align-self:end;font-size:12px}
.platform .ui-stack{container-type:inline-size}
.platform .mission{grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);align-items:start}
.platform .mission.single{grid-template-columns:minmax(0,1fr)}
.platform .mission .ui-panel{min-width:0}
.platform .ui-tl-detail a,.focus-agent a{color:var(--fu-accent)}
.platform .ui-row[data-selected]{background:var(--fu-accent-soft)}
@container (max-width:860px) { .platform .mission {grid-template-columns:minmax(0,1fr)} }
@media(max-width:540px){
 .platform .ui-seg{flex-wrap:wrap;width:100%}
 .platform .ui-seg > *{flex:1 auto;justify-content:center;min-height:40px;padding-inline:9px}
}
@media(max-width:660px){.platform .space-picker label{width:100%}.platform .space-picker select{font-size:16px}.platform .product{padding:16px;min-height:124px}}
`;
