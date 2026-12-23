import {tools,chosen,tidy,first} from './account.js'
import {text as e,brand} from './marks.js'
import {reduced,showSky,emblem,trackConnections,lift} from './sky.js'

const $=(q,p=document)=>p.querySelector(q), $$=(q,p=document)=>Array.from(p.querySelectorAll(q))
const frame=$('#frame'),main=$('main'),nav=$('.arrival-actions'),sky=$('.vista')

// Set only by the opt-in build that packages the licensed component bundle.
const withReveal=false
let arrival,ticket
const issue=$('#issue')
const s={name:frame.dataset.name,step:frame.dataset.screen,connections:[],agentName:'',orb:0,addAgent:false}
let available=[],busy=false,departing=false,dragStart=null,faces
const current=()=>available.find(t=>s.provider===t.id)
const title=(heading,detail)=>'<h1 tabindex="-1">'+e(heading)+'</h1>'+(detail?'<p>'+e(detail)+'</p>':'')
const button=(go,label,cls='quiet',attrs='')=>'<button type="button" class="'+cls+'" data-go="'+go+'" '+attrs+'>'+label+'</button>'
const submit=(go,label)=>'<p><button type="submit" data-submit="'+go+'">'+e(label)+'</button></p>'
const field=(id,label,value,max,placeholder)=>'<p><label for="'+id+'">'+label+'</label><input id="'+id+'" type="text" autocomplete="off" spellcheck="false" enterkeyhint="done" maxlength="'+max+'" placeholder="'+placeholder+'" value="'+e(value)+'" aria-describedby="error"></p><div role="alert" id="error" hidden></div>'

function connections(){
 return title('Connect your tools','Choose which accounts to use with Admetos.')+
  '<div class="services">'+available.map(t=>{
   const linked=s.connections.includes(t.id)
   return button('tool:'+t.id,brand(t.id,17)+'<span>'+e(linked?t.name+' connected':'Connect '+t.name)+'</span>',
    'ad-alt service',linked?'data-linked disabled':'')
  }).join('')+'</div><form>'+submit('next',chosen(s).length?'Continue':'Skip for now')+'</form>'
}
function connect(){
 const t=current()
 return title('Connect '+t.name,t.example)+'<form>'+submit('link','Continue to '+t.provider)+'</form>'+
   '<div class="note">Choose an account and review permissions with '+e(t.provider)+'.</div>'
}
function agent(){
 const swatches=faces.colors.map((c,i)=>button('color:'+i,'<span data-swatch="'+i+'"></span>','color',
  'aria-pressed="'+(s.orb===i)+'" aria-label="'+e(c.name[0].toUpperCase()+c.name.slice(1))+'"')).join('')
 return title('Your first agent','Choose a name and color. You can give your agent access to tools later.')+
  '<div class="portrait"><div class="face-slot" data-live aria-hidden="true"></div></div>'+
  '<div class="tint">'+button('palette','Change color','picker','aria-expanded="false" aria-controls="colors"')+'</div>'+
  '<div id="colors" hidden role="group" aria-label="Agent color">'+swatches+'</div>'+
  '<form novalidate>'+field('agent','Agent name',s.agentName,40,'Choose a name')+
   submit('create','Create agent')+'</form>'+
  button('later','Set up later')
}
function ready(){
 const subtitle=s.addAgent?s.agentName+' is your first agent.':'Your personal workspace is ready.'
 return title((ticket?'You’re all set, ':'Welcome, ')+first(s.name)+'.',subtitle)+'<form>'+submit('enter','Open workspace')+'</form>'
}
function mountFaces(){
 if($('[data-live]'))faces.renderFace($('[data-live]'),s.orb,160,!reduced.matches)
 if($('#colors')&&!$('#colors').hidden)for(const el of $$('[data-swatch]'))faces.renderFace(el,Number(el.dataset.swatch),32,false)
}
function changeColor(index){
 s.orb=index
 for(const el of $$('.color'))el.setAttribute('aria-pressed',String(Number(el.dataset.go.split(':')[1])===index))
 mountFaces()
}
function palette(state){
 $('#colors').hidden=!state
 $('.picker').setAttribute('aria-expanded',String(state))
 $('.picker').textContent=state?'Done':'Change color'
 if(state)mountFaces()
}
function view(step,direction='forward'){
 issue.hidden=true
 s.step=step
 const back=step==='connect'||(step==='agent'&&available.length)
 nav.innerHTML=back?button('back','Back','ac-back'):''
 // A single mark belongs to the current task. Back never moves it off center.
 const provider=step==='connect'?current().id:null
 const target=$('.arrival-provider')
 $('.arrival-mark').hidden=!!provider
 target.hidden=!provider
 target.innerHTML=provider?brand(provider,48):''
 const previous=frame.dataset.screen
 frame.dataset.screen=step
 main.innerHTML=({connections,connect,agent,ready})[step]()
 document.title=$('h1').textContent+' — Admetos'
 // Keep one sky and coordinate system as the form changes. One orbit per account.
 const sameOrbit=['connections','connect'].includes(step)&&['connections','connect'].includes(previous)
 if(!sameOrbit)sky.innerHTML=['connections','connect','ready'].includes(step)?emblem(s,step):''
 faces?.clearFaces()
 mountFaces()
 trackConnections(s)
 const value={identity:.035,connections:.25+chosen(s).length*.036,connect:.32,agent:.55,ready:.95,}[step]
 showSky(value,step==='ready'?2000:820)
 window.scrollTo({top:0,behavior:'instant'})
 if(direction!=='first'){
  $('h1').focus({preventScroll:true})
  if(!reduced.matches){
    main.getAnimations().forEach(a=>a.cancel())
    main.animate([{opacity:0,transform:'translateY(6px)',filter:'blur(4px)'},{opacity:1,transform:'none',filter:'blur(0)'}],{duration:420,easing:'cubic-bezier(.22,1,.36,1)'})
  }
 }
}

function back(){
 if(busy||departing)return
 if(s.step==='connect'){
  const id=s.provider
  view('connections','back')
  $('[data-go="tool:'+id+'"]').focus({preventScroll:true})
 }else if(s.step==='agent'&&available.length)view('connections','back')
}
function showError(text){
 issue.hidden=false
 issue.innerHTML=e(text)+' <a href="/dashboard">Open workspace</a>'
}
async function request(data){
 const res=await fetch('/welcome/steps',{method:'POST',headers:{'content-type':'application/json'},
  credentials:'same-origin',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(16000),body:JSON.stringify(data)})
 if(res.status===401){location.replace('/dashboard');return}
 if(!res.ok)throw Error('request')
 return res.json()
}
async function startup(){
 if(s.step==='identity'){
  showSky(.035,820)
  const field=$('#name')
  field.addEventListener('input',()=>{$('#error').hidden=true;field.removeAttribute('aria-invalid')})
  $('form').addEventListener('submit',event=>{
   if(tidy(field.value))return
   event.preventDefault()
   $('#error').textContent='Enter your display name.'
   $('#error').hidden=false;field.setAttribute('aria-invalid','true');field.focus()
  })
  return
 }
 // A provider callback never proves a link. Reload only the server's active accounts.
 if(location.search)history.replaceState(null,'','/welcome/steps')
 let lookupError=false
 showSky(.18,650)
 try{
  const [render,links]=await Promise.all([import('./agent.js'),frame.dataset.tools==='yes'?
   request({op:'list'}).catch(()=>{lookupError=true;return null}):null])
  faces=render
  if(links?.done){location.replace('/dashboard');return}
  if(links?.catalog){
   available=tools.flatMap(t=>{
    const row=links.catalog.find(c=>c.slug.toLowerCase()===t.id)
    return row?[{...t,config:row.id}]:[]
   })
   s.connections=available.filter(t=>links.accounts.some(a=>a.slug.toLowerCase()===t.id)).map(t=>t.id)
  }
  view(available.length?'connections':'agent','first')
  if(lookupError)showError('Connections are unavailable. You can try again from your workspace.')
 }catch{showError('Setup is unavailable. You can continue to your workspace.')}
}
function launch(){
 if(departing||s.step!=='ready')return
 departing=true;dragStart=null
 if(ticket&&arrival){
  const receipt=ticket;ticket=null
  try{arrival.arrive(s,receipt,()=>location.replace('/dashboard'))}
  catch{location.replace('/dashboard')}
  return
 }
 lift(1)
 frame.classList.add('depart')
 setTimeout(()=>location.replace('/dashboard'),reduced.matches?0:390)
}
async function handle(action){
 if(!action||busy||departing)return
 const [id,val]=action.split(':')
 if(id==='back')return back()
 if(id==='tool'){s.provider=val;return view('connect')}
 if(id==='next')return view('agent')
 if(id==='palette')return palette($('#colors').hidden)
 if(id==='color')return changeColor(Number(val))
 if(id==='enter')return launch()
 if(!['create','later','link'].includes(id))return
 const name=tidy(s.agentName)
 if(id==='create'&&!name){
  $('#error').hidden=false;$('#error').textContent='Enter a name for your agent.'
  $('#agent').setAttribute('aria-invalid','true');$('#agent').focus();return
 }
 busy=true;main.setAttribute('aria-busy','true');issue.hidden=true
 const input=$('#agent')
 if(input)input.readOnly=true
 try{
  const result=await request(id==='link'?{op:'link',config:current().config}:
    {op:'finish',...(withReveal?{reveal:true}:{}),agent:id==='create'?{name,orb:s.orb}:null})
  if(!result)return
  if(result.done){
   if(withReveal&&result.reveal){
    ticket=result.reveal
    // An immediate click before preload finishes still enters the account.
    import('./arrival.js').then(module=>{if(!departing){module.warm();arrival=module}}).catch(()=>{})
   }
   s.addAgent=!!result.agent
   if(result.agent){s.agentId=result.agent.id;s.agentName=result.agent.name;s.orb=result.agent.orb}
   view('ready');return
  }
  if(id==='link'&&result.url){location.assign(result.url);return}
  throw Error('incomplete')
 }catch{showError(id==='link'?'Couldn’t open this connection. Go back to try another.':'Couldn’t save your changes. Try again.')}
 finally{
  busy=false;main.removeAttribute('aria-busy')
  if(input)input.readOnly=false
 }
}
document.addEventListener('click',ev=>{const el=ev.target.closest('[data-go]');if(el)handle(el.dataset.go)})
main.addEventListener('submit',ev=>{
 if(s.step==='identity')return
 ev.preventDefault()
 handle(ev.submitter?.dataset.submit||$('[type="submit"]',ev.target)?.dataset.submit)
})
main.addEventListener('input',ev=>{
 if(ev.target.id!=='agent')return
 s.agentName=ev.target.value;ev.target.removeAttribute('aria-invalid');$('#error').hidden=true
})
document.addEventListener('keydown',ev=>{
 if(ev.key!=='Escape'||ev.repeat||ev.isComposing)return
 if(s.step==='agent'&&!$('#colors').hidden){palette(false);$('.picker').focus();return}
 back()
})
frame.addEventListener('pointerdown',ev=>{
 if(departing||s.step!=='ready'||ev.button||!ev.isPrimary||ev.target.closest('button'))return
 dragStart=ev.clientY;frame.setPointerCapture(ev.pointerId)
})
frame.addEventListener('pointermove',ev=>{
 if(dragStart!==null&&ev.isPrimary)lift(Math.max(0,Math.min(1,(dragStart-ev.clientY)/170)))
})
frame.addEventListener('pointerup',ev=>{
 if(dragStart===null||!ev.isPrimary)return
 const enter=dragStart-ev.clientY>58;dragStart=null;enter?launch():lift(0)
})
frame.addEventListener('pointercancel',()=>{if(dragStart!==null){dragStart=null;lift(0)}})
reduced.addEventListener('change',mountFaces)

addEventListener('pageshow',ev=>{if(ev.persisted)location.reload()})
startup()
