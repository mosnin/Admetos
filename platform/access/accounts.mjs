// Presentation layer. The existing Admetos edge still issues and validates all forms.
const sheet="/assets/account-v1.css"
export const css=`
body.ac[data-layout="auth"]{background:#f5f6f8;--screen:#fff;--hair:rgba(26,33,43,.10);--dim:#626874;--tint:#f2f4f7}
@media(prefers-color-scheme:dark){body.ac[data-layout="auth"]{background:#101113;--screen:#1b1c1f;--hair:rgba(255,255,255,.12);--dim:#b7bac4;--tint:#26282d}}
body.ac[data-layout="auth"] .ac-shell{display:flex;align-items:center;justify-content:center;min-height:100svh;padding:clamp(16px,5vh,56px) 16px;border-radius:0}
body.ac[data-layout="auth"] .ac-main{width:min(100%,476px);display:block;padding:44px 46px 40px;margin:auto;background:var(--screen);border:1px solid var(--hair);border-radius:26px;box-shadow:0 4px 22px rgba(0,0,0,.03);overflow:visible}
body.ac[data-layout="auth"] .ac-col{width:100%;max-width:none;margin:0}
body.ac[data-layout="auth"] .ac-top{margin:0 0 34px}
body.ac[data-layout="auth"] .ac-brand{letter-spacing:-.04em;font-size:19px}
body.ac[data-layout="auth"] main>h1{font-size:30px;font-weight:580;letter-spacing:-.043em;line-height:1.13}
body.ac[data-layout="auth"] main>h1+p:not([role]){margin:10px 0 28px;line-height:1.5;color:var(--dim)}
body.ac[data-layout="auth"] .ac-steps,body.ac[data-layout="auth"] .ac-art,body.ac[data-layout="auth"] .ui-gf{display:none}
body.ac[data-layout="auth"] main input:not([type=hidden],[type=checkbox],[type=radio]){font-size:16px;min-height:48px}
body.ac[data-layout="auth"] main button{min-height:46px}
body.ac[data-layout="auth"] main form button[name=accept][value=false]{background:transparent;color:var(--ui-ink);box-shadow:none}
body.ac[data-layout="auth"] .cf-turnstile{margin:0;line-height:0}
body.ac[data-layout="auth"] main ul li button:has(small){display:flex;align-items:center;gap:10px;padding:16px;flex-wrap:wrap;height:auto;min-height:64px;text-align:left;white-space:normal;border:1px solid var(--hair);border-radius:14px;justify-content:space-between}
body.ac[data-layout="auth"] main ul li button small{padding:4px 8px;border-radius:18px;font-size:12px;line-height:1.3;background:var(--tint);color:var(--dim)}
body.ac[data-layout="auth"] main .personal-note{margin:20px 0 0;font-size:13px;color:var(--dim);line-height:1.5}
@media(max-width:540px){
 body.ac[data-layout="auth"]{background:var(--screen)}
 body.ac[data-layout="auth"] .ac-shell{align-items:flex-start;padding:0}
 body.ac[data-layout="auth"] .ac-main, body.ac[data-layout="auth"] .ac-main:has(button[name=accept]){padding:clamp(32px,9svh,82px) clamp(10px,calc((100vw - 302px)/2),30px) 40px;max-width:446px;border-radius:0;box-shadow:none;border:0;margin:0 auto}
 body.ac[data-layout="auth"] .ac-main .ac-top{margin-bottom:36px}
}
@media(prefers-reduced-motion:reduce){body.ac[data-layout="auth"] *{animation:none!important;transition:none!important}}
`
const poster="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"
const widePoster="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"
const pixelShader=/*__PIXEL__*/""
const script=String.raw`(()=>{
 const body=document.body;
 const q=selector=>document.querySelector(selector);
 const reveal=q('[data-show]');
 if(reveal){
  reveal.hidden=false;
  reveal.addEventListener('click',()=>{
   const field=q('#password');
   field.type=field.type==='password'?'text':'password';
   reveal.setAttribute('aria-pressed',String(field.type==='text'));
  });
 }
 const picker=q('#ad-language');
 if(picker){
   const pairs=[
    ['Terms','Términos'],['Privacy','Privacidad'],['Cookies','Cookies'],
    ['Sign in to Admetos','Inicia sesión en Admetos'],['Create your account','Crea tu cuenta'],
    ['Sign up','Regístrate'],['Sign in','Inicia sesión'],['Email','Correo electrónico'],
    ['Use your password','Usa tu contraseña'],['Continue with Google','Continúa con Google'],
    ['Continue with AgentID','Continúa con AgentID'],
    ['or','o'],['Email me a code','Enviarme un código'],['Don’t have an account?','¿No tienes cuenta?'],
    ['Already have an account?','¿Ya tienes cuenta?'],['Trouble signing in?','¿Problemas para entrar?'],
    ['Continue to Poggle','Continuar a Poggle'],['We’ll send a code to verify your email.','Te enviaremos un código para verificar tu correo.'],
    ['Check your spam folder or','Revisa el correo no deseado o'],['reset your password','restablece tu contraseña']
   ];
   const entries=[];
   for(const el of document.querySelectorAll('.ad-copy,main label,main button[type=submit]')){
    const pair=pairs.find(p=>p[0]===el.textContent.trim());
    if(pair&&!el.children.length)entries.push([el,pair]);
   }
   picker.addEventListener('change',()=>{
    const es=picker.value==='es';
    document.documentElement.lang=es?'es':'en';
    for(const [el,pair] of entries)el.textContent=pair[es?1:0];
   });
   picker.parentElement.hidden=false;
 }
 const still=matchMedia('(prefers-reduced-motion: reduce)');
 const Audio=window.AudioContext||window.webkitAudioContext;
 const quiet=()=>still.matches||matchMedia('(forced-colors: active)').matches||navigator.connection?.saveData||document.hidden||!Element.prototype.animate;
 const close=ctx=>{if(ctx&&ctx.state!=='closed')void ctx.close().catch(()=>{})};

 // Only the last step of a direct sign-in opts in. Keep every other form native.
 // The user's submit gesture starts the audio clock, with no sound until success.
 if(Audio&&window.fetch&&document.querySelector('form[data-entry]')){
  let pending=false;
  document.addEventListener('submit',async event=>{
   const form=event.target;
   if(pending){event.preventDefault();return}
   if(event.defaultPrevented||!event.isTrusted||quiet()||!form.matches('form[data-entry][method=post]'))return;
   const path=form.getAttribute('action');
   if(!['/login/code','/login/password','/login/two-factor'].includes(path)||
      form.action!==location.origin+path||!form.querySelector('input[name=next][value="/dashboard"]')||
      form.querySelector('input[name=oauth_query]:not([value=""])'))return;
   let context;
   try{
    context=new Audio();
    if(context.state!=='running')void context.resume().catch(()=>{});
   }catch{close(context);return}
   const payload=new URLSearchParams(new FormData(form));
   event.preventDefault();
   pending=true;
   form.setAttribute('aria-busy','true');
   const controller=new AbortController();
   const timeout=setTimeout(()=>controller.abort(),30000);
   function release(){
    clearTimeout(timeout);
    form.removeAttribute('aria-busy');
    pending=false;
    close(context);
   }
   function report(message){
    let alert=q('main [role=alert]');
    if(!alert){
     alert=document.createElement('p');
     alert.setAttribute('role','alert');
     form.appendChild(alert);
    }
    alert.textContent=message;
    if(form.querySelector('.cf-turnstile')){try{window.turnstile?.reset()}catch{}}
    form.querySelector('input:not([type=hidden],[type=email])')?.focus();
   }
   let response;
   try{
    response=await fetch(path,{method:'POST',body:payload,redirect:'error',
     credentials:'same-origin',mode:'same-origin',cache:'no-store',signal:controller.signal,
     headers:{'X-Admetos-Entry':'orb-v2'}});
    clearTimeout(timeout);
    const next=response.headers.get('X-Admetos-Next');
    if(response.status===204&&next==='/dashboard'){
     form.querySelectorAll('input[type=password],#password,input[autocomplete=one-time-code]').forEach(el=>el.value='');
     if(quiet()){release();location.replace('/dashboard');return}
     const mount=document.createElement('div');
     mount.id='ad-orb';mount.inert=true;mount.setAttribute('aria-hidden','true');
     body.appendChild(mount);
     const shell=q('.ac-shell');
     if(shell)shell.inert=true;
     begin(mount,context);
     return;
    }
    if(response.status===204&&next&&/^\/(welcome|verify)(?:\?|$)/.test(next)){
     release();location.replace(next);return;
    }
    if(response.headers.get('content-type')?.includes('text/html')){
     const page=new DOMParser().parseFromString(await response.text(),'text/html');
     // The next challenge is still the form issued by the accounts service.
     const main=page.querySelector('body.ad-login main');
     if(main&&response.ok&&main.querySelector('form[action="/login/two-factor"]')&&!main.querySelector('script,iframe')){
      release();
      q('main').replaceWith(document.importNode(main,true));
      document.title=page.title;
      q('main input[autocomplete=one-time-code]')?.focus();
      return;
     }
     const error=main?.querySelector('[role=alert]')?.textContent;
     if(error){release();report(error);return}
    }
   }catch{}
   // Never automatically resubmit. A manual retry uses the native form.
   release();
   document.querySelectorAll('form[data-entry]').forEach(el=>el.removeAttribute('data-entry'));
   report('We couldn’t confirm your sign-in. Please try again.');
  });
 }

 function begin(host,context){
  let done=false,timeout,started=false;
  const events=['pointerdown','keydown','input','pagehide','orientationchange','admetos:finish','visibilitychange'];
  function finish(event){
   if(done)return;
   done=true;
   clearTimeout(timeout);
   for(const key of events)window.removeEventListener(key,finish,true);
   still.removeEventListener('change',finish);
   document.removeEventListener('admetos:playing',playing);
   const navigate=()=>location.replace('/dashboard');
   if(event?.type==='admetos:finish'&&!quiet()){
    body.classList.add('exiting');
    setTimeout(navigate,160);
   }else navigate();
  }
  function playing(){
   if(started||done)return;
   started=true;
   try{formSaved(context)}catch{}
   clearTimeout(timeout);
   timeout=setTimeout(finish,1800);
  }
  for(const key of events)window.addEventListener(key,finish,true);
  still.addEventListener('change',finish);
  document.addEventListener('admetos:playing',playing,{once:true});
  body.classList.add('intro');
  // The chime still belongs to the confirmed sign-in if the large player
  // misses its deadline. Keep the compact fallback through the handoff.
  function fallback(){
   if(done||started)return;
   host.setAttribute('data-static','');
   const content=q('#ad-entry-still');
   if(content)host.replaceChildren(content.content.cloneNode(true));
   playing();
   clearTimeout(timeout);
   timeout=setTimeout(finish,1280);
  }
  timeout=setTimeout(fallback,700);
  const script=document.createElement('script');
  script.src='/login/logo-orb-v4.js';
  script.onerror=fallback;
  document.head.appendChild(script);
 }
})();

// Cue Sounds · Form saved · sounds.cuedesign.space
// Only the original patch's oscillator, filtered noise and room are needed here.
function formSaved(context){
 const Audio=window.AudioContext||window.webkitAudioContext;
 if(!Audio||document.hidden)return;
 const x=context||new Audio(),rate=x.sampleRate;
 const node=(type,frequency,gain=0)=>{
  const f=x.createBiquadFilter(); f.type=type;f.frequency.value=frequency;f.gain.value=gain;return f;
 };
 const amp=v=>{const g=x.createGain();g.gain.value=v;return g};
 const warm=node('lowshelf',220,3),tame=node('highshelf',5500,-6),lp=node('lowpass',11000);
 lp.Q.value=.5;
 const sat=x.createWaveShaper(),cv=new Float32Array(1024);
 for(let i=0;i<cv.length;i++)cv[i]=Math.tanh((i/1023*2-1)*1.6)/Math.tanh(1.6);
 sat.curve=cv;sat.oversample='2x';
 const comp=x.createDynamicsCompressor();
 comp.threshold.value=-18;comp.ratio.value=2.5;comp.attack.value=.004;comp.release.value=.12;
 const dry=amp(1.551),mix=amp(1);
 dry.connect(warm).connect(tame).connect(lp).connect(sat).connect(mix);
 for(const [d,p,g] of [[.011,.7,.2],[.019,-.7,.16]]){
  const dl=x.createDelay(.05),pan=x.createStereoPanner();
  dl.delayTime.value=d;pan.pan.value=p;
  sat.connect(dl).connect(node('lowpass',3500)).connect(amp(g)).connect(pan).connect(mix);
 }
 const verb=x.createConvolver(),len=Math.floor(rate*1.1),ir=x.createBuffer(2,len,rate);
 for(let ch=0;ch<2;ch++){
  const data=ir.getChannelData(ch);let s=3+7*ch;
  for(let i=0;i<len;i++){s=s*16807%2147483647;data[i]=(s/2147483647*2-1)*Math.pow(1-i/len,4)*Math.min(i/(rate*.015),1)}
 }
 verb.buffer=ir;
 sat.connect(node('lowpass',3200)).connect(verb).connect(amp(.58)).connect(mix);
 mix.connect(comp).connect(amp(.9)).connect(x.destination);
 function play(source,start,peak,attack,decay,filter){
  const g=amp(0);
  g.gain.setValueAtTime(.0001,start);
  g.gain.linearRampToValueAtTime(peak,start+attack);
  g.gain.exponentialRampToValueAtTime(.0001,start+attack+decay);
  (filter?source.connect(filter):source).connect(g).connect(dry);
  source.start(start);source.stop(start+attack+decay+.05);
 }
 const t=x.currentTime+.012;
 [146.8,220,277.2,370].forEach((f,i)=>[-.05,.05].forEach(dt=>{
  const o=x.createOscillator();o.type='triangle';o.frequency.value=f*Math.pow(2,(dt-1)/12);
  play(o,t+i*.03,.055,.18,1.1);
 }));
 const buf=x.createBuffer(1,rate,rate),data=buf.getChannelData(0);let s=11,last=0;
 for(let i=0;i<rate;i++){
  s=s*16807%2147483647;const w=s/2147483647*2-1;
  last=(last+.04*w)/1.04;data[i]=w*.6+last*3;
 }
 const n=x.createBufferSource();n.buffer=buf;play(n,t,.05,.2,.7,node('lowpass',900));
 const close=()=>{if(x.state!=='closed')x.close().catch(()=>{})};
 // A blocked sound should never play late or wait for an unrelated gesture.
 if(x.state==='suspended')x.resume().catch(close);
 setTimeout(()=>{if(x.state!=='running')close()},180);
 setTimeout(close,2600);
 addEventListener('pagehide',close,{once:true});
}

${pixelShader}
`
const loginCss=`@font-face{font-family:InterDisplay;font-style:normal;font-weight:400;font-display:swap;src:url(/_astro/InterDisplay-Regular-subset.DjZSG2o8.woff2?v=4.1)format("woff2")}
@font-face{font-family:InterVariable;font-style:normal;font-weight:100 900;font-display:swap;src:url(/_astro/InterVariable-subset.BEj7YJOv.woff2?v=4.1)format("woff2")}
/* The entry player and the receiving page own this transition. */
@view-transition{navigation:none}
.ad-login{color-scheme:dark}
body.ac[data-layout="auth"].ad-login{--screen:#0a0a0a;--dim:#a1a1a1;--edge:#393939;--ui-accent:#bce5fd;--ui-primary:#a1d7ff;--ui-ink:#fafafa;--ui-ink-2:#a1a1a1;--ui-ink-3:#999;--ui-bad:#ffb5b5;
 font-family:InterVariable,Inter,sans-serif;font-feature-settings:"liga" 1,"calt" 1;
 background:var(--screen);color:#fafafa;isolation:isolate}
.ad-field{position:absolute;inset:auto 0 0;height:clamp(290px,56svh,880px);background:#0a0a0a;pointer-events:none;z-index:-1}
.ad-field img,.ad-field canvas{position:absolute;display:block;width:100%;height:100%;inset:0;image-rendering:pixelated}
.ad-field canvas{opacity:0;transition:opacity .4s ease}
.ad-field canvas[data-ready]{opacity:1}
body.ad-login.ac[data-layout="auth"] .ac-shell,body.ad-login.ac[data-layout="auth"] .ac-main,body.ad-login.ac[data-layout="auth"] .ac-col{
 display:block;box-sizing:border-box;max-width:none;width:100%;margin:0;padding:0;background:transparent;border:0;border-radius:0;box-shadow:none;overflow:visible}
body.ad-login.ac[data-layout="auth"] .ac-top{
 display:flex;align-items:center;justify-content:space-between;height:auto;min-height:44px;
 margin:0 auto;width:100%;max-width:1280px;padding:16px;border-bottom:1px solid #262626;box-sizing:border-box}
@media(min-width:1024px){body.ad-login.ac[data-layout="auth"] .ac-top{padding-block:32px}}
@media(min-width:1280px){body.ad-login.ac[data-layout="auth"] .ac-top{padding-inline:0}}
body.ad-login.ac[data-layout="auth"] .ac-brand,body.ad-login.ac[data-layout="auth"] .ac-brand img{width:24px;height:24px;border-radius:50%}
body.ad-login.ac[data-layout="auth"] main{box-sizing:border-box;width:min(100% - 40px,392px);margin:clamp(40px,6svh,116px) auto 0;padding-bottom:clamp(110px,18svh,254px)}
body.ad-login.ac[data-layout="auth"] main>h1{font:400 clamp(30px,3.2vw,40px)/1.2 InterDisplay,sans-serif;text-align:center;margin:0 0 32px;letter-spacing:-.025em}
body.ad-login.ac[data-layout="auth"] main>h1:has(+p:not([role])){margin-bottom:10px}
body.ad-login.ac[data-layout="auth"] main>h1+p:not([role]){color:var(--dim);margin:0 0 28px;font-size:15px;line-height:1.5;text-align:center}
body.ad-login.ac[data-layout="auth"] main form p>label{font-size:13px;margin-bottom:8px;letter-spacing:0;font-weight:450}
body.ad-login.ac[data-layout="auth"] main input:not([type=hidden],[type=checkbox],[type=radio]){
 border-radius:11px;background:#171717;border-color:var(--edge);color:#fafafa;min-height:46px;padding:12px 16px}
body.ad-login.ac[data-layout="auth"] main input:not([type=hidden],[type=checkbox],[type=radio]):focus{
 border-color:#94bed5;box-shadow:0 0 0 3px rgb(155 212 255/.10)}
body.ad-login.ac[data-layout="auth"] main input[type=password],body.ad-login.ac[data-layout="auth"] main input#password{padding-right:48px}
body.ad-login.ac[data-layout="auth"] main form>p:has(>button[type=submit]){margin-top:18px}
body.ad-login.ac[data-layout="auth"] main form p>button[type=submit],body.ad-login.ac[data-layout="auth"] main form>button[type=submit],body.ad-login.ac[data-layout="auth"] main .ad-alt{
 height:36px;min-height:36px;display:flex;align-items:center;justify-content:center;gap:9px;box-sizing:border-box;width:100%;font-size:12px;font-weight:500;letter-spacing:0;border-radius:999px!important;line-height:16px;padding:0 24px;
 color:#0a0a0a;border:0;box-shadow:none;text-decoration:none;background-blend-mode:overlay, normal, normal, normal, normal, normal;background-color:#b2f5e0;background-image:url("data:image/svg+xml,%3Csvg viewBox='0 0 2000 2000' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='noiseFilter'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.65' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23noiseFilter)'/%3E%3C/svg%3E"),radial-gradient(circle at 7% 81%,#9ec7fa 16%,#0000 53%),radial-gradient(circle at 5% 1%,#5055e7 7%,#0000 84%),radial-gradient(circle at 39% 52%,#4ee2f9 6%,#0000 68%),radial-gradient(circle at 11% 29%,#81d2fd 8%,#0000 74%),radial-gradient(circle at 90%,#c9fbfd 2%,#0000 85%)}
@media(hover:hover){body.ad-login.ac[data-layout="auth"] main form:not([action^="/login/resend"],[action^="/login/google"],[action^="/login/agentid"]) button[type=submit]:hover{background-blend-mode:overlay, normal, normal, normal, normal;background-color:#8577ca;background-image:url("data:image/svg+xml,%3Csvg viewBox='0 0 1227 1227' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='noiseFilter'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.65' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23noiseFilter)'/%3E%3C/svg%3E"),radial-gradient(circle at 98% 97%,#faf9bd 15%,#0000 50.2876%),radial-gradient(circle at 43% 92%,#b2b3dc 30.7808%,#0000 69%),radial-gradient(circle at 95% 18%,#facdcc 20%,#0000 80%),radial-gradient(circle at 72% 71%,#68c8ed 11%,#0000 69%)}}
body.ad-login.ac[data-layout="auth"] main .ad-alt,body.ad-login.ac[data-layout="auth"] main form[action^="/login/resend"]>button[type=submit],body.ad-login.ac[data-layout="auth"] main form:is([action^="/login/google"],[action^="/login/agentid"])>button[type=submit]{
 color:#fafafa;background:#262626;border:0;box-shadow:none;margin:0 0 10px;font-weight:500}
body.ad-login.ac[data-layout="auth"] main form[action^="/login/resend"]>button[type=submit]{margin-top:12px}
body.ad-login.ac[data-layout="auth"] main .ad-alt:hover,.ad-signup:hover{background:#303030}
body.ad-login.ac[data-layout="auth"] .cf-turnstile{margin:0 auto;line-height:0;max-width:100%}
body.ad-login.ac[data-layout="auth"] main .ad-or{display:flex;align-items:center;gap:16px;margin:20px 0;letter-spacing:0;color:var(--dim);font-size:12px;font-weight:500}
.ad-or:before,.ad-or:after{content:"";flex:1;height:1px;background:#ffffff24}
.ad-actions,.ad-lang,.ad-signup{display:flex;align-items:center;justify-content:center;gap:8px}
.ad-actions{gap:20px;font-size:12px}
.ad-lang{position:relative}
.ad-lang select{cursor:pointer;appearance:none;border:0;background:transparent;color:inherit;font:inherit;min-height:36px;padding:0 20px 0 25px;field-sizing:content}
.ad-lang svg{position:absolute;left:0;pointer-events:none}
.ad-lang svg:last-child{left:auto;right:0}
.ad-signup{border:0;background:#262626;min-height:36px;padding-inline:24px;border-radius:999px;color:white;text-decoration:none;font-weight:500}
.ad-login .ad-actions a,.ad-login .ad-actions select{color:#fafafa}
body.ad-login.ac[data-layout="auth"] main .ad-help,body.ad-login.ac[data-layout="auth"] main .ad-foot{margin:22px auto 0;text-align:center;color:var(--dim);font-size:14px;line-height:1.5}
body.ad-login.ac[data-layout="auth"] main .ad-help{margin-top:8px;border:none;background:none;padding:0}
body.ad-login.ac[data-layout="auth"] main .ad-help summary,body.ad-login.ac[data-layout="auth"] main a:not(.ad-alt){list-style:none;cursor:pointer;font-size:inherit;color:#fafafa;text-decoration:none}
.ad-help summary::-webkit-details-marker{display:none}
.ad-help p{margin:12px 0}
.ad-login #create-account,.ad-login:not(:has(#create-account:target)) .ad-new,.ad-login:has(#create-account:target) .ad-existing,.ad-login [hidden]{display:none!important}
.ad-login form p:has(#password){position:relative}
body.ad-login.ac[data-layout="auth"] main button[data-show]{display:grid;place-items:center;position:absolute;right:3px;bottom:2px;width:44px;height:44px;min-height:44px;padding:0;background:none;border:none;color:inherit;box-shadow:none;margin:0}
.ad-login button[data-show][aria-pressed=false] path:last-child{display:none}
#ad-orb{position:fixed;left:50%;top:50%;translate:-50% -50%;width:min(92vw,320px);aspect-ratio:16/9;z-index:100;pointer-events:none}
#ad-orb *{pointer-events:none!important}
body:not(.intro) #ad-orb{display:none}
@keyframes ad-focus{from{opacity:0;filter:blur(11px);transform:translateY(5px)}to{opacity:1;filter:none;transform:none}}
@media(max-width:680px){

 body.ad-login.ac[data-layout="auth"] main{margin-top:clamp(32px,6.6svh,64px);width:min(100% - 40px,392px)}
 body.ad-login.ac[data-layout="auth"] main>h1{font-size:clamp(26px,7.7vw,30px);margin-bottom:28px}
 .ad-actions{gap:16px;font-size:12px}
 .ad-signup{min-height:36px;padding-inline:19px}
}
@media(max-width:334px){body.ad-login.ac[data-layout="auth"] main{width:calc(100% - 20px)}}
@media(max-height:560px){body.ad-login.ac[data-layout="auth"] main{margin-top:24px}}
@media(prefers-reduced-motion:reduce),(forced-colors:active){#ad-orb,.ad-field canvas{display:none}}
body.ad-login.ac[data-layout="auth"] main .ad-copy.ad-existing:has(+h1.ad-new){margin-bottom:32px}
body.ad-login.ac[data-layout="auth"] main:has(p.ad-existing) h1.ad-existing{margin-bottom:12px}
body.ad-login.ac[data-layout="auth"] main p.ad-copy.ad-existing{text-align:center;color:var(--dim);margin:0 0 25px}
body.ad-login.ac[data-layout="auth"] main form:is([action^="/login/google"],[action^="/login/agentid"]){margin:0 0 10px}
body.ad-login.ac[data-layout="auth"] main form:is([action^="/login/google"],[action^="/login/agentid"])>button[type=submit]{margin:0}
body.ad-login.ac[data-layout="auth"] main form:is([action^="/login/google"],[action^="/login/agentid"])>button[type=submit]:hover{background:#303030}
.ad-login form button svg{flex-shrink:0}
body.ad-login.ac[data-layout="auth"] main .ad-legal{display:flex;justify-content:center;flex-wrap:wrap;margin:26px auto 0;gap:8px 20px}
body.ad-login.ac[data-layout="auth"] main .ad-legal a:not(.ad-alt){font-size:12px;color:#a1a1a1;text-decoration:none;padding-block:8px}
body.ad-login.ac[data-layout="auth"] main .ad-legal a:hover{text-decoration:underline}

body.ad-login.ac[data-layout="auth"] main .ad-help summary:hover,body.ad-login.ac[data-layout="auth"] main a:not(.ad-alt):hover{text-decoration:underline;text-underline-offset:3px}
body.ad-login.ac[data-layout="auth"] .ac-back{color:#a1a1a1}
body.ad-login.ac[data-layout="auth"] main .ad-help summary{color:#bdbdbd;font-size:13px}
.ad-login .ad-lang select option{background:#1a1a1a}
body.ac.ad-login{position:relative;min-height:100svh}
.ad-login .ad-field{-webkit-mask-image:linear-gradient(transparent,rgba(0,0,0,.06) 25%,rgba(0,0,0,.45) 55%,black 86%);mask-image:linear-gradient(transparent,rgba(0,0,0,.06) 25%,rgba(0,0,0,.45) 55%,black 86%)}
.ad-login #ad-orb{color:#fafafa}
.ad-login.intro.exiting #ad-orb{opacity:0;filter:blur(5px);transition:opacity .16s ease,filter .16s ease}
.ad-login.intro .ac-shell{animation:ad-out .23s ease both;pointer-events:none}
.ad-login form[aria-busy=true] button[type=submit]{cursor:progress;opacity:.7}
@keyframes ad-out{to{opacity:0;filter:blur(10px);transform:translateY(-3px)}}
#ad-orb[data-static]{display:grid;place-items:center;container-type:inline-size}
#ad-orb[data-static] .ad-lockup{animation:ad-focus .4s ease both}
@media (max-height:720px) and (min-width:681px){
 body.ad-login.ac[data-layout="auth"] .ac-top{padding-block:16px}
 body.ad-login.ac[data-layout="auth"] main{margin-top:30px}
}
.ad-lockup{display:flex;gap:2.002cqw;align-items:center;font:400 8.0078125cqw/1 InterDisplay,sans-serif;letter-spacing:-.025em;transform:translateY(-.145cqw)}
.ad-lockup img{width:7.5cqw;height:7.5cqw;border-radius:50%}
`
const playerCss=/*__ORB_CSS__*/""
const loginSheet="/login/admetos-v5.css",motion="/login/admetos-prism-v5.js",orb="/login/logo-orb-v4.js"
const intro=/*__ORB__*/""
const field='<div class="ad-field" aria-hidden="true"><picture><source media="(min-width:681px)" srcset="/login/field-wide-v3.webp"><img src="/login/field-v3.webp" alt=""></picture><canvas id="ad-prism"></canvas></div>'
const lockup='<div class="ad-lockup"><img data-orb src="/admetos-mark-96.png" alt=""><span data-wordmark>Admetos</span></div>'
const icon=(paths,w=19)=>'<svg width="'+w+'" height="'+w+'" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+paths+'</svg>'
const globe=icon('<circle cx="12" cy="12" r="9.5"/><path d="M2.5 12h19M12 2.5C6 8 6 16 12 21.5 18 16 18 8 12 2.5"/>')
const chevron=icon('<path d="m5 9 7 7 7-7"/>',16)
const lock=icon('<rect x="4.75" y="10" width="14.5" height="11" rx="2.2"/><path d="M8 10V7a4 4 0 1 1 8 0v3"/>')
const eye=icon('<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/><path d="M3 3l18 18"/>',21)
const signup='<a class="ad-copy ad-existing" href="#create-account">Sign up</a>'
const signin='<a class="ad-copy ad-new" href="#sign-in">Sign in</a>'
const actions='<div class="ad-actions"><label class="ad-lang" hidden>'+globe+'<select id="ad-language" aria-label="Language"><option value="en">English</option><option value="es">Español</option></select>'+chevron+'</label>'+signup.replace('ad-copy','ad-signup ad-copy')+signin.replace('ad-copy','ad-signup ad-copy')+'</div>'
const help='<p class="ad-foot"><span class="ad-copy ad-existing">Don’t have an account?</span><span class="ad-copy ad-new">Already have an account?</span> '+signup+signin+'</p><details class="ad-help"><summary class="ad-copy">Trouble signing in?</summary><p><span class="ad-copy">Check your spam folder or</span> <a class="ad-copy" href="/forgot">reset your password</a>.</p></details><nav class="ad-legal" aria-label="Legal"><a class="ad-copy" href="/legal/terms">Terms</a><a class="ad-copy" href="/legal/privacy">Privacy</a><a class="ad-copy" href="/legal/cookies">Cookies</a></nav>'
const assets='<link rel="preload" href="/_astro/InterDisplay-Regular-subset.DjZSG2o8.woff2?v=4.1" as="font" type="font/woff2" crossorigin><link rel="stylesheet" href="'+loginSheet+'"><script defer src="'+motion+'"></script>'
function asset(req,type,body){
 return new Response(req.method==="HEAD"?null:body,{headers:{"content-type":type,"cache-control":"public, max-age=3600","x-content-type-options":"nosniff","cross-origin-resource-policy":"same-origin"}})
}
// Vendor artwork served inline so login makes no third-party image requests.
// https://www.gstatic.com/images/branding/productlogos/googleg/v6/24px.svg
const googleMark=`<svg aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg" height="18" viewBox="0 0 24 24" width="18"><path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4"/><path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/><path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05"/><path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/><path d="M1 1h22v22H1z" fill="none"/></svg>`
// https://www.agentid.com/brand/icon-white.svg
const agentIdMark=`<svg aria-hidden="true" focusable="false" width="17" height="17" viewBox="0 0 351 339" fill="none" xmlns="http://www.w3.org/2000/svg">
<path d="M318.029 88.3407C196.474 115.33 153.48 115.321 33.9244 88.3271C30.6216 87.5814 27.1432 88.9727 25.3284 91.8313L1.24109 129.774C-1.76483 134.509 0.965276 140.798 6.46483 141.898C152.613 171.13 197.678 171.182 343.903 141.835C349.304 140.751 352.064 134.641 349.247 129.907L326.719 92.0479C324.95 89.0744 321.407 87.5907 318.029 88.3407Z" fill="#FAFAFA"/>
<path d="M75.9931 246.6L149.939 311.655C151.973 313.444 151.633 316.969 149.281 318.48L119.141 337.84C117.283 339.034 114.951 338.412 113.933 336.452L70.1276 252.036C68.0779 248.086 72.7553 243.751 75.9931 246.6Z" fill="#FAFAFA"/>
<path d="M274.025 246.6L200.08 311.655C198.046 313.444 198.385 316.969 200.737 318.48L230.877 337.84C232.736 339.034 235.068 338.412 236.085 336.452L279.891 252.036C281.941 248.086 277.263 243.751 274.025 246.6Z" fill="#FAFAFA"/>
<path d="M138.75 198.472L152.436 192.983C155.238 191.918 157.77 191.918 158.574 191.918C164.115 192.126 169.564 192.232 175.009 192.235C180.454 192.232 185.904 192.126 191.444 191.918C192.248 191.918 194.78 191.918 197.583 192.983L211.269 198.472C212.645 199.025 214.082 199.382 215.544 199.448C218.585 199.587 221.733 199.464 224.63 198.811C225.706 198.568 226.728 198.103 227.704 197.545L243.046 188.784C244.81 187.777 246.726 187.138 248.697 186.9L258.276 185.5H259.242H263.556L262.713 190.965L256.679 234.22C255.957 238.31 254.25 242.328 250.443 245.834L187.376 299.258C184.555 301.648 181.107 302.942 177.562 302.942H175.009H172.457C168.911 302.942 165.464 301.648 162.643 299.258L99.5761 245.834C95.7684 242.328 94.0614 238.31 93.3393 234.22L87.3059 190.965L86.4624 185.5H90.7771H91.7429L101.322 186.9C103.293 187.138 105.208 187.777 106.972 188.784L122.314 197.545C123.291 198.103 124.313 198.568 125.389 198.811C128.286 199.464 131.434 199.587 134.474 199.448C135.936 199.382 137.373 199.025 138.75 198.472Z" fill="#FAFAFA"/>
<path d="M102.47 0.847827C205.434 44.796 156.456 42.1015 248.434 1.63153C252.885 -1.09955 258.353 1.88915 259.419 7.69219L269.235 61.1686L270.819 69.7893L263.592 71.8231L263.582 71.8259C190.588 92.3069 165.244 92.0078 86.7576 71.7428L79.1971 69.7905L80.9925 60.8681L91.8401 6.91975C92.9559 1.3706 98.105 -1.55777 102.47 0.847827Z" fill="#FAFAFA"/>
</svg>`

// Only use the original form's validated resume fields. Keep user input out of URLs.
function passwordLink(html,hasProviders){
 const fields=html.match(/<form method="post" action="\/login">([\s\S]*?)<\/form>/)?.[1]||""
 const args=new URLSearchParams()
 for(const v of fields.matchAll(/<input type="hidden" name="(oauth_query|next)" value="([^"]*)"/g)){
  if(v[2])args.set(v[1],v[2].replaceAll("&amp;","&").replaceAll("&#39;","'").replaceAll("&quot;",'"'))
 }
 const href="/login/password"+(args.size?"?"+args.toString().replaceAll("&","&amp;"):"")
 return '<a href="'+href+'" class="ad-alt ad-existing">'+lock+'<span class="ad-copy">Use your password</span></a><div class="ad-or'+(hasProviders?'':' ad-existing')+'"><span class="ad-copy">or</span></div>'
}
function authPage(html,isPoggle){
 if(!html.includes('<body class="ac" data-layout="auth"')||!html.includes('<div class="ac-shell">')||!html.includes('</head>'))return html
 html=html.replace('<body class="ac" data-layout="auth"','<body class="ac ad-login" data-layout="auth"')
  .replace('src="/brand-mark-96.png"', 'src="/admetos-mark-96.png"')
  .replace('src="/admetos-mark-96.png" width="28" height="28"', 'src="/admetos-mark-96.png" width="24" height="24"')
  .replace('content="light dark"','content="dark"')
  .replace('</head>',()=>assets+(intro?'<link rel="prefetch" href="'+orb+'" as="script" media="(prefers-reduced-motion: no-preference)">':'')+'</head>')
  .replace('<div class="ac-shell">',()=>field+'<div class="ac-shell">')
  .replace('class="ac-main rounded-sheet"','class="ac-main"')
  .replace(/<div class="cf-turnstile"(?= )[^>]*>/g, tag => tag.replace('data-sitekey=', (tag.includes('data-appearance=') ? '' : 'data-appearance="interaction-only" ') + 'data-theme="dark" data-size="flexible" data-sitekey='))
 if(html.includes('<form method="post" action="/login/password">')){
  return html.replace(/(<input id="password" [^>]+>)/,m=>m+'<button hidden type="button" data-show aria-label="Show password" aria-pressed="false">'+eye+'</button>')
 }
 if(!html.includes('<h1>Welcome to Admetos</h1>')||!html.includes('action="/login"'))return html
 const title='<h1 class="ad-copy ad-existing">Sign in to Admetos</h1><h1 class="ad-copy ad-new">Create your account</h1>'
 // Only display forms the issuer actually offered. Keep resume fields
 // and submit via native navigation so the browser follows the provider.
 const providers=[]
 html=html.replace(/<form method="post" action="\/login\/(google|agentid)">[\s\S]*?<\/form>/g,(form,id)=>{
  const mark=id==="google"?googleMark:agentIdMark
  providers.push(form.replace(/(Continue with (?:Google|AgentID))<\/button>/,
   (_,text)=>mark+'<span class="ad-copy">'+text+'</span></button>'))
  return ''
 })
 const alt=passwordLink(html,providers.length>0)
 const copy=/<p>(?:Continue to ([^<]*?)\. )?One email signs you in or creates your account\.<\/p>/
 const app=html.match(copy)?.[1]
 const context=isPoggle?'Continue to Poggle':app?'Continue to '+app:''
 return html.replace('</header>',()=>actions+'</header>')
  .replace('<main>','<main id="sign-in"><span id="create-account"></span>')
  .replace('<h1>Welcome to Admetos</h1>',()=>title)
  .replace(copy,()=>'<p class="ad-copy ad-new">We’ll send a code to verify your email.</p>'+(context?'<p class="ad-copy ad-existing">'+context+'</p>':''))
  .replace('<form method="post" action="/login">',m=>providers.join('')+alt+m)
  .replace('<button type="submit">Continue</button>','<button type="submit">Email me a code</button>')
  .replace('</main>',()=>help+'</main>')
}
const pg="https://www.poggle.xyz/app/spaces/callback"
export function personal(html){
 // Only include choices the identity service already offered to this account.
 const ul=/<ul>((?:<li><form method="post" action="\/select-org">[\s\S]*?<\/form><\/li>)+)<\/ul>/
 const match=ul.exec(html)
 if(!match)return html
 const rows=match[1].match(/<li>[\s\S]*?<\/li>/g)||[]
 const allowed=rows.filter(row=>row.includes("<small>Personal</small>"))
 if(allowed.length!==1)return html
 return html.replace(match[0],()=>'<ul>'+allowed[0]+'</ul>').replace(/<details[^>]*><summary>Create a workspace<\/summary>[\s\S]*?<\/details>/,'').replace('<h1>Choose a workspace</h1>','<h1>Open your Spaces</h1><p>Poggle stores your private Spaces in your personal workspace.</p>')
}
// The email form posts to /login. A restored tab must still identify the
// requesting product when the browser reloads that POST as a GET. Reuse the
// issuer's query on the form's own path. Never send credentials, OTPs, or a
// provider response to the callback ourselves.
function keepAppRequest(html,url){
 const encoded=html.match(/<input type="hidden" name="oauth_query" value="([^"]+)"/)?.[1]
 const recovery=url.pathname==="/forgot"||url.pathname.startsWith("/forgot/")||url.pathname==="/reset"
 const raw=encoded?encoded.replaceAll("&amp;","&").replaceAll("&#39;","'").replaceAll("&quot;",'"')
   :recovery?url.search.slice(1):""
 const params=new URLSearchParams(raw)
 if(params.get("response_type")==="code"&&params.get("client_id")&&params.get("redirect_uri")&&params.get("sig")){
  // Keep the exact byte ordering of the signed request, including repeated
  // parameters. Only propagate an authorization request, never a grant.
  if(["code","code_verifier","access_token","password","id_token"].some(k=>params.has(k)))return html
  const query=raw.replaceAll("&","&amp;").replaceAll('"',"&quot;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll("#","%23")
  return html
   .replace(/<form method="post" action="(\/(?:login(?:\/(?:password|code|resend|two-factor|google|agentid))?|select-org|consent|forgot(?:\/resend)?|reset))">/g,
    (_,path)=>'<form method="post" action="'+path+'?'+query+'">')
   .replace(/href="(\/(?:forgot|login))"/g,(_,path)=>'href="'+path+'?'+query+'"')
 }
 const next=html.match(/<input type="hidden" name="next" value="(\/oauth2\/authorize\?[^"]+)"/)?.[1]
 if(!next)return html
 const query=new URLSearchParams({next:next.replaceAll("&amp;","&").replaceAll("&#39;","'").replaceAll("&quot;",'"')})
 return html.replace(/<form method="post" action="(\/(?:login(?:\/(?:password|code|resend|two-factor|google|agentid))?|welcome|verify(?:\/resend)?))">/g,
  (_,path)=>'<form method="post" action="'+path+'?'+query+'">')
}

export function render(html,url,client){
 if(!html.includes('data-layout="auth"'))return html
 const p=url.searchParams
 const isPoggle=p.get('redirect_uri')===pg && p.get("client_id")===client
 html=html.replace('</head>','<link rel="stylesheet" href="'+sheet+'"></head>')
  .replace(/<div class="ac-art [^>]*>[\s\S]*?(?=<div class="ac-main )/,'')
  .replace(/<div class="ui-gf" aria-hidden="true">[\s\S]*?(?=<div class="ac-col">)/,'')
  .replace('<script src="/assets/floor.js" defer></script>','')
 html=html.replace(/(<a class="ac-brand" [^>]*>)(<img[^>]+>)Admetos<\/a>/g,'$1$2</a>').replace('class="ac-brand"','class="ac-brand" aria-label="Admetos"')
 if(/^\/login(?:\/(?:code|resend|password|two-factor|(?:google|agentid)(?:\/callback)?))?\/?$/.test(url.pathname)){
  html=authPage(html,isPoggle).replace("<h1>Welcome to Admetos</h1>","<h1>Sign in</h1>")
 }
 if(isPoggle&&url.pathname==="/select-org")html=personal(html)
 return keepAppRequest(html,url)
}
const tokens=["etag","last-modified","content-length","content-encoding"]
export default {async fetch(req,env){
 const url=new URL(req.url),path=url.pathname
 if(path===sheet)return new Response(css,{headers:{"content-type":"text/css; charset=utf-8","cache-control":"public, max-age=600","x-content-type-options":"nosniff"}})
 if(req.method==="GET"||req.method==="HEAD"){
  if(path===motion||path==="/login/admetos-prism-v4.js")return asset(req,"text/javascript; charset=utf-8",script)
  if(path===loginSheet||path==="/login/admetos-v4.css")return asset(req,"text/css; charset=utf-8",loginCss+playerCss)
  if(path===orb&&intro)return asset(req,"text/javascript; charset=utf-8",intro)
  if(path==="/login/field-wide-v3.webp")return asset(req,"image/webp",Uint8Array.from(atob(widePoster),c=>c.charCodeAt(0)))
  if(path==="/login/field-v3.webp")return asset(req,"image/webp",Uint8Array.from(atob(poster),c=>c.charCodeAt(0)))
 }
 const r=await env.EDGE.fetch(req)
 if(path==="/dashboard"||path.startsWith("/dashboard/"))return r
 // A same-origin enhancement of the existing direct form. The identity service
 // always receives the original request and remains the sole redirect authority.
 const direct=["/login/code","/login/password","/login/two-factor"]
 const enhanced=intro&&req.method==="POST"&&direct.includes(path)&&!url.search&&
  req.headers.get("origin")===url.origin&&req.headers.get("X-Admetos-Entry")==="orb-v2"
 if([302,303].includes(r.status)){
  const loc=r.headers.get("location")||""
  const home=loc==="/dashboard"||loc==="https://admetos.si/dashboard"
  if(enhanced&&(home||/^\/(welcome|verify)(?:\?|$)/.test(loc))){
   const h=new Headers(r.headers)
   for(const k of [...tokens,"location","content-type"])h.delete(k)
   h.set("cache-control","private, no-store")
   h.set("X-Admetos-Next",home?"/dashboard":loc)
   return new Response(null,{status:204,headers:h})
  }
  return r
 }
 if(!r.body||!r.headers.get("content-type")?.includes("text/html"))return r
 const h=new Headers(r.headers)
 for(const k of tokens)h.delete(k)
 h.set("cache-control","private, no-store")
 let html=await r.text()
 html=render(html,url,env.CLIENT_ID)
 // Constrain the final form to its own POST endpoint and the possible
 // second-factor step. Never apply this to OAuth or a custom destination.
 const policy=h.get("content-security-policy")
 if(intro&&url.origin==="https://admetos.si"&&html.includes('class="ac ad-login"')&&
  policy?.startsWith("default-src 'none';")&&!/connect-src|,/.test(policy)){
  const allowed=new Set()
  html=html.replace(/<form method="post" action="(\/login\/(?:code|password|two-factor))">([\s\S]*?)<\/form>/g,(form,action,fields)=>{
   if(!fields.includes('name="next" value="/dashboard"')||/name="oauth_query" value="[^"]+/.test(fields))return form
   allowed.add(action)
   allowed.add("/login/two-factor")
   return form.replace("<form ", '<form data-entry="" ')
  })
  if(allowed.size){
   h.set("content-security-policy",policy+"; connect-src "+[...allowed].map(p=>url.origin+p).join(" "))
   html=html.replace('<link rel="prefetch" href="'+orb+'"','<link rel="preload" href="'+orb+'"')
    .replace('</body>',()=>'<template id="ad-entry-still">'+lockup+'</template></body>')
  }
 }
 return new Response(html,{status:r.status,statusText:r.statusText,headers:h})
}}
