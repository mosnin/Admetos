// Orbital twilight. The geometry, atmosphere, drifting cloud field and light are computed live.
// Earth lights: NASA Earth Observatory, images by Joshua Stevens, using Suomi NPP VIIRS
// data from Miguel Román, NASA GSFC. Black Marble 2016, 3 km, 38°W–58°E / 66°N–2°N.
// https://eoimages.gsfc.nasa.gov/images/imagerecords/144000/144898/BlackMarble_2016_3km.jpg
const vs = `#version 300 es
in vec2 xy;
void main(){gl_Position = vec4(xy,0.,1.);}`;
const fs = `#version 300 es
precision highp float;
uniform vec2 size;
uniform float clock,ready,drift,flight;
uniform sampler2D map;
out vec4 color;

float sat(float n){return clamp(n,0.,1.);}
float hash(vec2 p){
  vec3 f=fract(vec3(p.xyx)*vec3(.1031,.1030,.0973));
  f+=dot(f,f.yzx+33.33);
  return fract((f.x+f.y)*f.z);
}
float grain(vec2 p){
  vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),mix(hash(i+vec2(0.,1.)),hash(i+1.),f.x),f.y);
}
float weather(vec2 p){
  mat2 R=mat2(1.70,1.24,-1.24,1.70);
  float v=0.;
  float g=.53;
  for (int i=0;i<6;i++) {v+=grain(p)*g;p=R*p+12.38;g*=.49;}
  return v;
}
void main(){
  vec2 s=gl_FragCoord.xy/size;
  s.y = 1.-s.y;
  if(s.y<.19||s.y>.79){color=vec4(0.,0.,0.,1.);return;}
  float ratio=size.x/size.y;
  float wide=smoothstep(.41,1.66,ratio);
  float rise=mix(.072,.157,wide)*(1.-.29*flight);
  float r=ratio*ratio*.125/rise+.5*rise;
  float crest=.459-.027*clock+.002*sin(drift*.16);
  vec2 p=vec2((s.x-.5)*ratio, s.y-crest-r);
  float radial=length(p);
  float h=radial-r;
  float dx=p.x;
  float px=1./size.y;
  float k=mix(.68,1.,wide);
  float sunX=ratio*mix(-.205,.065,clock)*(1.-flight);
  float sunY = -sqrt(max(.0001,r*r-sunX*sunX)) + k*mix(.143,-.023,pow(clock,2.7))-.016*flight;
  vec2 sun=(p-vec2(sunX,sunY))/k;
  float radius=length(sun);
  float dawn=smoothstep(.22,1.,clock);
  float shine=smoothstep(.74,1.,clock);
  float ray=abs(dx-sunX)/k;
  float day=exp(-2.7*ray)*(.12+1.5*dawn);
  float arch=.83+.17*cos(2.5*dx/ratio);
  vec3 col=vec3(.009,.013,.023);
  float vignet=1.-smoothstep(.35,.62,abs(s.x-.5));
  float horizon=h/k;
  float dist=abs(horizon);
  float surf=-h;
  if (h<px && h>-.283) {
    // A surface point on the visible spherical cap, in the frame of the moving observer.
    float rho=clamp(radial/r,.0001,1.);
    float span=mix(.39,.77,wide);
    float alpha=span*asin(rho);
    vec2 tang=p/max(radial,.00001)*sin(alpha);
    float incl=radians(55.)-1.570796*span;
    float lat=asin(-tang.y*cos(incl)+cos(alpha)*sin(incl));
    float lon=atan(tang.x,cos(alpha)*cos(incl)+tang.y*sin(incl));
    vec2 coord=vec2((degrees(lon)+44.+10.*clock+6.*flight+1.3*sin(drift*.055))/96.,(66.-degrees(lat))/64.);
    vec2 uv=clamp(coord,.001,.999);
    float tile=smoothstep(.001,.065,min(min(coord.x,1.-coord.x),min(coord.y,1.-coord.y)));
    vec3 ground=textureLod(map,uv,mix(.1,1.8,1.-smoothstep(0.,.014,surf))).rgb*ready;
    vec3 glow=textureLod(map,uv,3.15).rgb*ready;
    vec2 cu=coord*vec2(18.,23.)+drift*vec2(.002,.0005);
    cu+=vec2(grain(cu*.68+12.),grain(cu*.85))*.96;
    float cloud=weather(cu*vec2(3.,6.));
    float fill=smoothstep(.28,.83,cloud);
    float mass=fill*smoothstep(.33,.79,weather(cu*.52));
    float rough=max(0.,cloud-.38)+.4*grain(cu*42.);
    float urban=max(ground.r-.023,0.);
    float cities=(pow(urban,1.02)*1.1+max(0.,glow.r-.052)*.7)*(1.-.75*mass);
    float mask=(1.-smoothstep(.063,.283,surf))*smoothstep(.0,.009,surf);
    float post=smoothstep(.08,.62,ground.b+.06)*tile;
    vec3 lights=mix(vec3(1.,.56,.28),vec3(1.,.93,.77),sat(.16+cities*.48));
    col+=lights*cities*tile*(1.-.8*dawn)*smoothstep(0.,.007,surf);
    col+=vec3(.045,.13,.25)*(.2+.45*post+.4*rough)*exp(-surf*19.);
    col+=vec3(.13,.21,.32)*(.30+dawn*1.75)*mass*(.2+rough);
    col+=vec3(.75,.68,.71)*(mass+rough*.28)*pow(day,1.38)*exp(-surf*21.);
    col*=mask;
  }
  // Nested optical depths at the limb: violet airglow, Rayleigh blue, and the lower haze.
  float below=max(0.,-horizon);
  float above=max(0.,horizon);
  float optical=exp(-above*24.-below*32.);
  col+=vec3(.016,.062,.15)*exp(-above*8.-below*12.)*arch;
  col+=vec3(.031,.14,.49)*optical*arch;
  col+=vec3(.08,.37,.62)*exp(-above*125.-below*71.)*arch;
  col+=vec3(.48,.76,.98)*exp(-dist*492.)*arch;
  col+=vec3(.0,.19,.45)*exp(-abs(horizon-.005)*440.)*arch;
  col+=vec3(.07,.045,.08)*exp(-abs(horizon-.022)*122.)*arch;
  float air=smoothstep(-.058,.002,horizon);
  float sunUp=smoothstep(-.033,.007,horizon);
  float mie=exp(-ray*4.)*dawn;
  col+=vec3(.7,.24,.065)*mie*exp(-abs(horizon-.007)*106.);
  col+=vec3(.46,.185,.12)*mie*exp(-abs(horizon-.019)*41.);
  col+=vec3(.09,.07,.24)*mie*exp(-abs(horizon-.046)*41.);
  col+=vec3(.49,.22,.07)*day*exp(-above*60.-below*160.);
  col+=vec3(.81,.46,.29)*day*exp(-8.*radius)*air;
  col+=vec3(.26,.27,.69)*day*exp(-4.*radius)*smoothstep(-.09,.01,horizon);
  col+=vec3(.96,.76,.47)*(.08+dawn)*exp(-ray*11.)*exp(-abs(horizon)*115.);
  col+=vec3(1.45,1.5,1.83)*(.15+.85*shine)*exp(-20.*radius)*sunUp;
  col+=vec3(1.6,1.3,.97)*shine*exp(-radius*39.)*sunUp;
  col+=vec3(.65,.83,1.)*shine*exp(-abs(sun.y)*620.-abs(sun.x)*10.)*sunUp;
  col+=vec3(2.3)*shine*(1.-smoothstep(.008,.011,radius))*smoothstep(-.0015,.0008,horizon);
  col+=flight*vec3(.17,.38,.75)*exp(-radius*6.)*smoothstep(-.04,.04,horizon);
  col+=flight*vec3(.48,.7,1.)*exp(-abs(horizon-.004)*191.)*arch;
  col=1.-exp(-col);
  col*=mix(.53,1.,vignet);
  col*=smoothstep(.19,.427,s.y)*(1.-smoothstep(.575,.79,s.y));
  col+=vec3((hash(gl_FragCoord.xy)-.5)*.005);
  color=vec4(col,1.);
}`;
const atlas = new URL('./night-still.webp',import.meta.url).href;
const texture = new URL('./night.webp',import.meta.url).href;
const clamp = x=>Math.max(0,Math.min(1,Number(x)||0));

// Six frames from the same 3D renderer at both aspect ratios for devices
// without WebGL2. Each clock change is immediate and user-directed.
function fallback(canvas,t0){
  let frame=0,dead=false,t=t0;
  const image=new Image(), ctx=canvas.getContext('2d');
  function paint(){
    frame=0;
    if(dead)return;
    const {clientWidth:w,clientHeight:h}=canvas;
    if(!w||!h)return;
    const mobile=w/h<.9,src=mobile?422:1280;
    if(!ctx){
      canvas.style.background='black url("'+atlas+'") '+(mobile?100:0)+'% '+(20*Math.round(5*t))+'% / '+100*1702/src+'% 600% no-repeat';
      return;
    }
    if(!image.naturalWidth)return;
    const dpr=Math.min(2,window.devicePixelRatio||1);
    const W=Math.round(w*dpr),H=Math.round(h*dpr);
    if(canvas.width!==W||canvas.height!==H){canvas.width=W;canvas.height=H;}
    const n=t*5,lo=Math.floor(n);
    ctx.globalAlpha=1;
    ctx.drawImage(image,mobile?1280:0,lo*720,src,720,0,0,W,H);
    if(lo<5&&n>lo){
      ctx.globalAlpha=n-lo;
      ctx.drawImage(image,mobile?1280:0,(lo+1)*720,src,720,0,0,W,H);
      ctx.globalAlpha=1;
    }
  }
  const render=()=>{if(!frame&&!dead)frame=requestAnimationFrame(paint);};
  image.onload=render;
  image.src=atlas;
  const watch=new ResizeObserver(render);
  watch.observe(canvas);render();
  return {set(v){t=clamp(v);render();},destroy(){dead=true;cancelAnimationFrame(frame);watch.disconnect();image.onload=null;canvas.style.background='';}};
}

// Give canvas an explicit CSS width & height. set(0..1) may be called every animation frame.
export function night(canvas){
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  let gl;
  try { gl=canvas.getContext('webgl2',{alpha:true,depth:false,antialias:false,stencil:false,powerPreference:'low-power'}); } catch{}
  if(!gl)return fallback(canvas,0);
  let frame=0,t=0,flight=0,dead=false,watch,visibility,tex,pr,buf,phase=0,ready=0,last=0,visible=true,still;
  const image=new Image();
  function set(v){
    if(dead)return;
    t=clamp(v);
    if(still)still.set(t);
    else if(visible&&!frame&&!document.hidden)frame=requestAnimationFrame(run);
  }
  function clean(){
    cancelAnimationFrame(frame);
    watch?.disconnect();visibility?.disconnect();image.onload=null;
    canvas.removeEventListener('webglcontextlost',lost);
    document.removeEventListener('visibilitychange',again);
    reduced.removeEventListener?.('change',again);
    gl.deleteTexture(tex||null);gl.deleteBuffer(buf||null);gl.deleteProgram(pr||null);
  }
  function destroy(){
    if(dead)return;
    dead=true;
    if(still)still.destroy();else clean();
  }
  function lost(){clean();still=fallback(canvas,t);}
  function again(){prev=-1;set(t);}
  const shader=(type,source)=>{
    const obj=gl.createShader(type); gl.shaderSource(obj,source); gl.compileShader(obj);
    gl.attachShader(pr,obj); gl.deleteShader(obj);
  };
  pr=gl.createProgram();
  shader(gl.VERTEX_SHADER,vs);shader(gl.FRAGMENT_SHADER,fs);
  gl.linkProgram(pr);
  if(!gl.getProgramParameter(pr,gl.LINK_STATUS)||gl.getParameter(gl.MAX_TEXTURE_SIZE)<3600){
    clean();return fallback(canvas,0);
  }
  gl.useProgram(pr);
  buf=gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER,buf);
  gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW);
  const id=gl.getAttribLocation(pr,'xy');
  gl.enableVertexAttribArray(id);gl.vertexAttribPointer(id,2,gl.FLOAT,false,0,0);
  const u=Object.fromEntries(['size','clock','ready','drift','flight'].map(key=>[key,gl.getUniformLocation(pr,key)]));
  tex=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,tex);
  gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array([0,0,0,255]));
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
  let prev=-1,w=0,h=0;
  function resize(){
    const W=canvas.clientWidth,H=canvas.clientHeight;
    const scale=Math.min(2,window.devicePixelRatio||1,Math.sqrt(1720000/Math.max(1,W*H)));
    w=Math.max(2,Math.round(W*scale));h=Math.max(2,Math.round(H*scale));again();
  }
  function run(now){
    frame=0;if(dead||!visible||document.hidden)return;
    const dt=Math.min(180,now-last);
    if(dt>=82||t!==prev||ready<1&&ready>0){
      last=now;prev=t;
      if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
      gl.viewport(0,0,w,h);
      if(!reduced.matches)phase+=dt*.001;
      if(ready>0)ready=reduced.matches?1:Math.min(1,ready+dt*.0025);
      gl.uniform2f(u.size,w,h);gl.uniform1f(u.clock,t);gl.uniform1f(u.ready,ready);gl.uniform1f(u.drift,phase);gl.uniform1f(u.flight,flight);
      gl.drawArrays(gl.TRIANGLES,0,3);
    }
    if(!reduced.matches)frame=requestAnimationFrame(run);
  }
  image.onload=()=>{
    if(dead||still)return;
    gl.bindTexture(gl.TEXTURE_2D,tex);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,image);
    gl.generateMipmap(gl.TEXTURE_2D);ready=.001;again();
  };
  image.src=texture;
  watch=new ResizeObserver(resize);watch.observe(canvas);resize();
  if('IntersectionObserver' in window){
    visibility=new IntersectionObserver(entries=>{visible=entries.at(-1).isIntersecting;if(visible)again();});
    visibility.observe(canvas);
  }
  canvas.addEventListener('webglcontextlost',lost);
  document.addEventListener('visibilitychange',again);
  reduced.addEventListener?.('change',again);
  return {set,destroy,fly(v){flight=clamp(v);}};
}
