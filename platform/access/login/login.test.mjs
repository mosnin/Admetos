import {test} from 'node:test';
import assert from 'node:assert/strict';
import worker from './dist/worker.mjs';

const url = path => 'https://admetos.si'+path;
const html = (body,status=200) => new Response(body,{status,headers:{
  'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; script-src 'self'",
  'ETag':'"original"', 'Set-Cookie':'upstream=unchanged; Secure; HttpOnly'
}});
const redirect = location => new Response(null,{status:303,headers:{
  location,'Set-Cookie':'upstream=unchanged; Secure; HttpOnly'
}});
const marker = '__Secure-ad-orb=1';
const home = '<head></head><body class="ac platform" data-overview><main id="main">Workspace</main></body>';
const signIn = '<head></head><body class="ac" data-layout="auth"><div class="ac-shell"><header></header><main>'+
  '<h1>Welcome to Admetos</h1><p>One email signs you in or creates your account.</p>'+
  '<form method="post" action="/login"><input type="hidden" name="oauth_query" value="a=1&amp;b=2">'+
  '<input type="email" name="email"><div class="cf-turnstile" data-sitekey="test"></div>'+
  '<button type="submit">Continue</button></form></main></div></body>';

async function pass(path, response, method='GET', cookie=''){
  const req = new Request(url(path),{method, headers:{cookie},body:method==='POST'?'fixture':undefined});
  let sent = 0;
  const result = await worker.fetch(req,{CLIENT_ID:'public-fixture',EDGE:{fetch(request){
    assert.equal(request,req);
    assert.equal(request.bodyUsed,false);
    sent++;
    return response;
  }}});
  assert.equal(sent,1);
  return result;
}

test('preserves original account fields, Turnstile, return context and policy',async()=>{
  const response = await pass('/login?client_id=public-fixture&redirect_uri=https%3A%2F%2Fwww.poggle.xyz%2Fapp%2Fspaces%2Fcallback',html(signIn));
  const body = await response.text();
  assert.match(body,/Sign in to Admetos/);
  assert.match(body,/Continue to Poggle/);
  assert.match(body,/data-sitekey="test"/);
  assert.match(body,/href="\/login\/password\?oauth_query=a%3D1%26b%3D2"/);
  assert.match(body,/name="oauth_query" value="a=1&amp;b=2"/);
  assert.equal(body.match(/action="\/login"/g).length,1);
  assert.doesNotMatch(body,/id="ad-orb"|action="\/login\/google"|<script>/);
  assert.equal(response.headers.get('content-security-policy'),html('').headers.get('content-security-policy'));
  assert.equal(response.headers.get('etag'),null);
  assert.equal(response.headers.get('cache-control'),'private, no-store');
});

test('renders each issued provider form once with its own mark and resume fields',async()=>{
  const google = '<form method="post" action="/login/google"><input type="hidden" name="next" value="/dashboard"><button type="submit">Continue with Google</button></form>';
  const agent = google.replace('/login/google','/login/agentid').replace('Google','AgentID');
  for(const path of ['/login','/login/agentid/callback','/login/google/callback']){
    const body = await (await pass(path,html(signIn.replace('</main>',google+agent+'</main>')))).text();
    for(const provider of ['Google','AgentID']){
      const action='action="/login/'+provider.toLowerCase()+'"';
      assert.equal(body.split(action).length,2);
      assert.ok(body.indexOf(action)<body.indexOf('action="/login"'));
      const form=body.split(action)[1].split('</form>')[0];
      assert.ok(form.includes('name="next" value="/dashboard"'));
      assert.ok(form.includes('aria-hidden="true"'));
      assert.ok(form.includes(provider==='Google'?'#4285F4':'viewBox="0 0 351 339"'));
      assert.ok(form.includes('<span class="ad-copy">Continue with '+provider+'</span>'));
    }
  }
});

test('wrong code, partial sign-in, unrelated destinations and product redirects stay silent',async()=>{
  for(const [path,res] of [['/login',redirect('/dashboard')],['/login/code',html(signIn,400)],
    ['/login/password',redirect('/login/two-factor')],['/login/code',redirect('/dashboard-extra')],
    ['/login/code',redirect('https://www.poggle.xyz/app/spaces/callback')]]){
    const result=await pass(path,res,'POST');
    assert.equal(result.status,res.status);
    assert.equal(result.headers.get('location'),res.headers.get('location'));
    assert.doesNotMatch(result.headers.get('set-cookie'),/ad-orb/);
    assert.doesNotMatch(await result.text(),/id="ad-orb"/);
  }
});

test('native redirects pass through with the original account cookies only',async()=>{
  for(const path of ['/login/password','/login/code','/login/two-factor','/login/google/callback','/login/agentid/callback','/welcome','/verify']){
    const upstream=redirect(path.endsWith('callback')?url('/dashboard'):'/dashboard');
    assert.equal(await pass(path,upstream,path.endsWith('callback')?'GET':'POST'),upstream);
    assert.deepEqual(upstream.headers.getSetCookie(),['upstream=unchanged; Secure; HttpOnly']);
  }
});

test('even stale intro markers cannot inject login assets into the dashboard',async()=>{
  for(const path of ['/dashboard','/dashboard/','/dashboard/projects']){
    for(const cookie of [marker,'a=b; __Secure-ad-orb=dock; other=1']){
      const upstream=html(home);
      const result=await pass(path,upstream,'GET',cookie);
      assert.equal(result,upstream);
      assert.equal(await result.text(),home);
    }
  }
});

test('normal dashboard, access denied, logged-out and non-HTML requests pass through untouched',async()=>{
  for(const [res,cookie,method] of [[html(home),''],[html(home),'other'+marker],[html(home),marker+'0'],
    [redirect('/login'),marker],[html(home,403),marker],[html(home),marker,'POST'],[Response.json({ok:true}),marker]]){
    assert.equal(await pass('/dashboard',res,method,cookie),res);
  }
});

test('same-origin assets support HEAD and serve the built player without an upstream call',async()=>{
  for(const [file,type] of [['admetos-v5.css','text/css'],['field-v3.webp','image/webp'],['field-wide-v3.webp','image/webp'],
    ['logo-orb-v4.js','text/javascript'],['admetos-prism-v5.js','text/javascript']]){
    for(const method of ['GET','HEAD']){
      const res=await worker.fetch(new Request(url('/login/'+file),{method}),{});
      assert.equal(res.status,200);
      assert.equal(res.headers.get('content-type').split(';')[0],type);
      assert.equal(res.headers.get('cross-origin-resource-policy'),'same-origin');
      assert.equal((await res.arrayBuffer()).byteLength>0,method==='GET');
    }
  }
});

const augmented = {'X-Admetos-Entry':'orb-v2',Origin:'https://admetos.si'};
async function finalStep(path,upstream,headers=augmented){
  let calls=0;
  const req=new Request(url(path),{method:'POST',headers,body:'fixture=1'});
  const result=await worker.fetch(req,{EDGE:{fetch(r){
    calls++;
    assert.equal(r,req);
    assert.equal(r.bodyUsed,false);
    return upstream;
  }}});
  assert.equal(calls,1);
  return result;
}

test('only the user-initiated direct form gets a narrowly scoped connection',async()=>{
  const input='<input type="hidden" name="next" value="/dashboard">';
  const form=signIn.replace('action="/login"','action="/login/password"').replace(/<input type="hidden"[^>]+>/,input);
  const permitted=await pass('/login/password',html(form));
  assert.match(await permitted.text(),/form data-entry=""/);
  assert.equal(permitted.headers.get('content-security-policy'),
    html('').headers.get('content-security-policy')+'; connect-src '+url('/login/password')+' '+url('/login/two-factor'));
  for(const other of [form.replace('/dashboard','/account'),form.replace(input,''),form.replace(input,input+'<input name="oauth_query" value="abc">')]){
    const r=await pass('/login/password',html(other));
    assert.doesNotMatch(await r.text(),/form data-entry/);
    assert.equal(r.headers.get('content-security-policy'),html('').headers.get('content-security-policy'));
  }
});

test('email, password and MFA acknowledge verified dashboard arrival without repeating the POST',async()=>{
  for(const path of ['/login/password','/login/code','/login/two-factor']){
    const r=await finalStep(path,redirect('/dashboard'));
    assert.equal(r.status,204);
    assert.equal(r.headers.get('x-admetos-next'),'/dashboard');
    assert.equal(r.headers.get('location'),null);
    assert.equal(r.headers.get('cache-control'),'private, no-store');
    assert.deepEqual(r.headers.getSetCookie(),['upstream=unchanged; Secure; HttpOnly']);
  }
  assert.equal(await (await pass('/dashboard',html(home))).text(),home);
});

test('no success signal for failed sign-in, new verification, external redirects, or unrelated requests',async()=>{
  for(const r of [html(signIn,401),html(signIn,429),html(signIn,200),redirect('/verify?next=%2Fdashboard'),
    redirect('/welcome?next=%2Fdashboard'),redirect('https://www.poggle.xyz/app/spaces/callback')]){
    const result=await finalStep('/login/code',r);
    assert.notEqual(result.headers.get('x-admetos-next'),'/dashboard');
    assert.doesNotMatch(result.headers.get('set-cookie'),/ad-orb/);
    if(r.status===303&&r.headers.get('location').startsWith('/'))assert.equal(result.headers.get('x-admetos-next'),r.headers.get('location'));
  }
  const response=await finalStep('/login/code',redirect('/dashboard'),{...augmented,Origin:'https://example.invalid'});
  assert.equal(response.status,303);
  assert.equal(response.headers.get('x-admetos-next'),null);
});

test('login and wordmark share the homepage font assets and lower shader',async()=>{
  const css=await (await worker.fetch(new Request(url('/login/admetos-v5.css')),{})).text();
  assert.match(css,/InterDisplay-Regular-subset/);
  assert.match(css,/InterVariable-subset/);
  assert.match(css,/\.ad-lockup.+InterDisplay/);
  assert.match(css,/inset:auto 0 0;height:clamp/);
  assert.match(css,/width:min\(92vw,320px\)/);
  assert.doesNotMatch(css,/ad-arrival|data-dock|ad-rail/);
  const markup=signIn.replace('<header></header>','<header><a class="ac-brand" href="/"><img src="/brand-mark-96.png" alt="">Admetos</a></header>');
  const page=await (await pass('/login',html(markup))).text();
  assert.match(page,/src="\/admetos-mark-96.png"/);
  assert.doesNotMatch(page,/brand-mark-96/);
});

test('the lower canvas uses the complete OpenShaders field and four-tap pixel pass',async()=>{
  const script=await (await worker.fetch(new Request(url('/login/admetos-prism-v5.js')),{})).text();
  assert.doesNotThrow(()=>new Function(script));
  assert.match(script,/const float LAYERS = 70.0;/);
  assert.match(script,/const float FLOW_SPEED = 0.388939738;/);
  assert.match(script,/const float PHASE = 24.2018814;/);
  assert.equal(script.match(/ink \+= sceneInk/g).length,4);
  assert.match(script,/oklchToLinear/);
  assert.match(script,/191.0 \/ 360.0/);
  assert.match(script,/120.0 \/ 360.0/);
  assert.doesNotMatch(script,/ad-arrival|data-dock|ad-rail/);
});

test('both entry modes keep verification without reserving a widget slot', async () => {
 for (const path of ['/login','/login?mode=signup']) {
  const body=await (await pass(path,html(signIn))).text();
  assert.match(body,/data-appearance="interaction-only"/);
  assert.match(body,/data-sitekey="test"/);
 }
 const script=await (await worker.fetch(new Request(url('/login/admetos-prism-v5.js')),{})).text();
 assert.doesNotMatch(script,/1000\s*\/\s*30|Math.min\(\(now/);
});

test('product sign-in keeps the original authorization request on native form navigation',async()=>{
  const query='response_type=code&client_id=public-fixture&redirect_uri=https%3A%2F%2Fwww.poggle.xyz%2Fapp%2Fspaces%2Fcallback&state=a%2Bb&ba_param=x&ba_param=y&sig=fixture'
  const escaped=query.replaceAll('&','&amp;')
  const scoped=signIn.replace('a=1&amp;b=2',escaped)
  for(const path of ['/login','/login/code','/login/resend','/login/password','/login/two-factor','/login/google','/login/agentid']){
    const form=scoped.replace('action="/login"','action="'+path+'"')
    const body=await (await pass('/login?'+query,html(form))).text()
    assert.ok(body.includes('action="'+path+'?'+escaped+'"'),path)
    assert.ok(body.includes('name="oauth_query" value="'+escaped+'"'))
    assert.doesNotMatch(body,/form data-entry/)
  }
  const login=await (await pass('/login?'+query,html(scoped))).text()
  assert.ok(login.includes('href="/forgot?'+escaped+'"'))
  const done=await (await pass('/reset?'+query,html(scoped.replace(/<main>[\s\S]*<\/main>/,'<main><a href="/login">Sign in</a></main>')))).text()
  assert.ok(done.includes('href="/login?'+escaped+'"'))
  const native=await finalStep('/login/code?'+query,redirect('/dashboard'))
  assert.equal(native.status,303)
  assert.equal(native.headers.get('x-admetos-next'),null)
});
