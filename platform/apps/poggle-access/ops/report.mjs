// Offline operator copy. Never load a script, remote font, beacon or tracker.
const text = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (char) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[char],
  )
const date = (ms) =>
  ms ? new Date(ms).toISOString().slice(0, 19).replace('T', ' ') + ' UTC' : 'Unconfirmed'
const item = (state, caption) => `<span class="state ${state}">${text(caption)}</span>`
export function report(r) {
  const ok = r.rows.filter((c) => c.status === 'confirmed').length
  function review(item) {
    if (!/^[a-f0-9]{64}$/.test(r.release?.manifest ?? '') || !item.missing.includes('app_registration'))
      return ''
    const target = 'https://admetos.si/operator/apps?product=poggle&pin=' + r.release.manifest
    return item.review === target
      ? `<br><a href="${text(target)}" rel="noopener noreferrer" target="_blank">Review in Admetos</a>`
      : ''
  }
  const checks = Object.fromEntries(r.rows.map((c) => [c.id, c.requirement]))
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<title>Poggle · Production readiness</title>
<style>
:root { color-scheme: light dark; --ink:#191b20; --muted:#5c616b; --line:#dcdfe4; --paper:#fff; --good:#15644b; --hold:#864513; --sub:#f6f7f9 }
@media (prefers-color-scheme: dark) { :root { --ink:#f2f3f4; --muted:#acb3be; --line:#393c43; --paper:#16171a; --good:#8ad5b9; --hold:#f6bb89; --sub:#212328 } }
* { box-sizing:border-box }
body { font:14px/1.52 -apple-system,BlinkMacSystemFont,"Segoe UI",Arial,sans-serif; color:var(--ink); background:var(--paper); margin:0; text-rendering:optimizeLegibility }
main { max-width:1040px; margin:auto; padding:28px 36px 54px }
nav,.head,.check { display:flex; align-items:baseline; gap:10px 24px; justify-content:space-between; flex-wrap:wrap }
nav { border-bottom:1px solid var(--line); padding-bottom:14px; font-size:13px }
nav div { display:flex; gap:20px }
a { color:inherit; text-underline-offset:3px; text-decoration-color:var(--muted) }
h1,h2,p { margin:0 }
h1 { font-size:25px; letter-spacing:-.7px; margin:24px 0 6px }
h2 { font-size:17px; letter-spacing:-.32px }
section { margin-top:26px }
.head { padding:0 0 9px; border-bottom:1px solid var(--line) }
small,.meta,.head span,dt { color:var(--muted); font-size:13px }
.state { font-size:13px; font-weight:600; color:var(--muted) }
.confirmed { color:var(--good) }
.hold { color:var(--hold) }
summary { cursor:pointer; padding:12px 0; font-weight:500 }
summary span { float:right; margin-left:8px }
details,.check,.action { border-bottom:1px solid var(--line) }
details div { padding:0 0 15px 17px }
.action { display:grid; grid-template-columns:175px minmax(0,1fr); gap:6px 14px; padding:11px 0 }
.check { padding:7px 0 }
p { max-width:84ch }
code { font-size:12px; overflow-wrap:anywhere }
dl { margin:0 }
dd { margin:0 0 10px }
dt { margin-bottom:2px }
ul { margin:0 0 9px; padding-left:17px }
aside { background:var(--sub); padding:12px 14px; margin-top:16px; border-radius:5px; font-size:13px }
@media(max-width:640px){ main { padding:16px 17px 38px } .check { display:grid; grid-template-columns:minmax(0,1fr) auto; gap:10px } .action { grid-template-columns:1fr } nav div { gap:12px } h1 { font-size:22px } summary { font-size:13px } }
@media print { main { padding:0 } .action,details,.check {break-inside:avoid} nav div {display:none} :root {--paper:white;--ink:black;--muted:#454545;--good:#174e36;--hold:#5d3115} }
</style>
<main>
<nav><strong>Admetos &nbsp; / &nbsp; Poggle</strong><div><a href="#decisions">Paths</a><a href="#actions">Actions</a><a href="#controls">Checks</a><a href="#sources">Evidence</a></div></nav>
<h1>Production readiness${r.release ? ' · Revision ' + text(r.release.revision) : ''}</h1>
<p class="meta">Reviewed ${date(r.assessedAt)} &nbsp; · &nbsp; ${ok} of ${r.rows.length} checks confirmed</p>
<aside>${r.expiresAt ? 'Use this snapshot until ' + date(r.expiresAt) + ' or the next deployment, whichever comes first.' : 'Recheck the release and telemetry before rollout.'} Each workspace still needs its own consent, project access and live acceptance test. This report cannot authorize work.</aside>
<section id="decisions"><div class="head"><h2>Deployment paths</h2><span>Open a path for its acceptance test</span></div>
${r.decisions
  .map(
    (
      p,
    ) => `<details><summary>${p.missing.length ? item('hold', 'Hold · ' + p.missing.length) : item('confirmed', 'Checked')}${text(p.name)}</summary>
<div>${p.missing.length ? 'Outstanding checks<ul>' + p.missing.map((k) => '<li>' + text(checks[k]) + '</li>').join('') + '</ul>' : ''}<strong>${text(p.owner)}</strong><p>${text(p.acceptance)}</p></div></details>`,
  )
  .join('')}</section>
<section id="actions"><div class="head"><h2>Next actions</h2><span>${r.next.length} configuration steps</span></div>
${r.next.map((a) => `<div class="action"><strong>${text(a.owner)}</strong><p>${text(a.action)}${review(a)}</p></div>`).join('') || '<p>Continue with the workspace acceptance tests above.</p>'}</section>
<section id="controls"><div class="head"><h2>Release checks</h2><span>${ok} confirmed</span></div>
${r.rows.map((x) => `<div class="check"><span>${text(x.requirement)}</span>${item(x.status, { confirmed: 'Confirmed', hold: 'Hold', unknown: 'Unknown' }[x.status])}</div>`).join('')}</section>
<section id="sources"><div class="head"><h2>Evidence</h2><span>Read-only snapshot</span></div>
<div class="action"><strong>Cloudflare</strong><p>${date(r.observedAt)}</p></div>
<div class="action"><strong>Identity window</strong><p>${date(r.identityMinute)}</p></div>
${Object.entries(r.versions)
  .map(
    ([name, v]) =>
      `<div class="action"><strong>${text(name[0].toUpperCase() + name.slice(1))}</strong><code>${text(v ?? 'Unconfirmed')}</code></div>`,
  )
  .join('')}
${r.release ? ['manifest', 'kit', 'map'].map((k) => `<div class="action"><strong>${{ manifest: 'Service manifest', kit: 'Agent kit', map: 'Product map' }[k]} SHA-256</strong><code>${text(r.release[k])}</code></div>`).join('') : ''}
</section>
<aside>Internal operations. Evidence covers the observed versions and a recent service aggregate. An aggregate cannot identify a specific person or prove a completed sign-in. Rerun checks on changes and before enabling additional work.</aside>
</main>
</html>`
}
