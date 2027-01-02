{
const $=(s,r=document)=>r.querySelector(s),$$=(s,r=document)=>[...r.querySelectorAll(s)];
const calm=matchMedia('(prefers-reduced-motion:reduce)').matches;
const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const ICON={gear:'<path d="M9.7 4.1a2.3 2.3 0 0 1 4.6 0 2.3 2.3 0 0 0 3.4 2 2.3 2.3 0 0 1 2.3 4 2.3 2.3 0 0 0 0 3.8 2.3 2.3 0 0 1-2.3 4 2.3 2.3 0 0 0-3.4 2 2.3 2.3 0 0 1-4.6 0 2.3 2.3 0 0 0-3.4-2 2.3 2.3 0 0 1-2.3-4 2.3 2.3 0 0 0 0-3.8 2.3 2.3 0 0 1 2.3-4 2.3 2.3 0 0 0 3.4-2"/><circle cx="12" cy="12" r="3"/>',
bolt:'<path d="M13 2 4 14h7l-1 8 10-12h-8z"/>',moon:'<path d="M21 12.5A9 9 0 1 1 11.500 3a6 6 0 0 0 9.500 9.500"/>',usb:'<path d="M7 3v5M13 3v5M5 8h10v4a5 5 0 0 1-10 0z"/><path d="M10 17v1a3 3 0 0 0 6 0v-1a3 3 0 0 1 5 0v4"/>',
check:'<path d="M20 6 9 17l-5-5"/>',down:'<path d="m6 9 6 6 6-6"/>',arrow:'<path d="M5 12h14M13 6l6 6-6 6"/>',file:'<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M10 12.500v5l4-2.500z"/>',cam:'<rect x="3" y="6" width="13" height="12" rx="3"/><path d="m16 10 5-3v10l-5-3"/>',
phone:'<rect x="7" y="2.500" width="10" height="19" rx="2.500"/><path d="M11 5h2"/>',pc:'<rect x="4" y="5" width="16" height="11" rx="1.500"/><path d="M2 19h20"/>'};
$$('[data-i]').forEach(e=>e.innerHTML=`<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[e.dataset.i]}</svg>`);

/* ---- 共通の状態: iPhone・PC・ターミナルが同じものを見る ---- */
/* 言葉: 英語のときだけ en.js の表で置き換える (日本語の文がキー) */
const EN=document.documentElement.dataset.l==='en'?window.MADO_EN:null;
const T=t=>EN?EN[t]??t:t;
function tr(root){
  if(!EN)return;const w=document.createTreeWalker(root,NodeFilter.SHOW_TEXT),all=[];while(w.nextNode())all.push(w.currentNode);
  for(const n of all){if(n.parentElement.closest('script,style,[lang]:not(html)'))continue;const k=n.nodeValue.trim();if(k&&k in EN)n.nodeValue=n.nodeValue.replace(k,()=>EN[k])}
  for(const e of root.querySelectorAll('[aria-label],[alt]'))for(const a of ['aria-label','alt']){const k=e.getAttribute(a);if(k&&k in EN)e.setAttribute(a,EN[k])}
}
if(EN)document.querySelectorAll('a[href*="apps.apple.com/jp/"]').forEach(a=>a.href=a.href.replace('/jp/','/'));
if(EN)document.querySelectorAll('.store img').forEach(i=>{i.src=i.getAttribute('src').replace('-ja-','-en-')});
tr(document.body);
if(EN){const f=document.querySelector('.t4.inv strong');if(f)f.textContent='Free'}
const S={rec:false,t:0,rate:1,conn:true,zoom:.5,z:.5,got:0,unsent:0,file:'',saved:false,finishing:false,light:false,cable:true,via:'usb',res:'4K',fps:'60',live:'1080p60',guide:'off',pguide:'off',tab:'rec',dim:false,pcopen:false,ps:false,pq:false,login:false,lan:false};
// 録画の自動ビットレート (Mbps)。アプリの autoRecMbps と同じ
const rate=()=>({'720p':10,'1080p':20,'4K':45}[S.res]*(S.fps==='60'?1.55:1))*1e6/8;
const two=n=>String(n).padStart(2,'0'),clock=s=>{s=Math.floor(s);return two(s/3600|0)+':'+two((s/60|0)%60)+':'+two(s%60)};
const size=n=>n>=1e9?(n/1e9).toFixed(1)+' GB':Math.round(n/1e6)+' MB',zl=z=>Math.round(z*10)/10+'×';
const name=()=>{const d=new Date;return `${d.getFullYear()}${two(d.getMonth()+1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}_${{'720p':'1280x720','1080p':'1920x1080','4K':'3840x2160'}[S.res]}_${S.fps}fps.mp4`};
const put=(k,v)=>$$(`[data-${k}]`).forEach(e=>{if(e.textContent!==T(v))e.textContent=T(v)});
const start=()=>{if(S.rec)return;Object.assign(S,{rec:true,t:0,got:0,unsent:0,file:name(),saved:false,finishing:false})};
const stop=()=>{if(!S.rec)return;S.rec=false;S.rate=1;S.finishing=true};
const setZoom=z=>S.zoom=Math.min(5,Math.max(.5,z));
let relink=0,lockT=0;
function link(on){S.cable=on;S.conn=false;clearTimeout(relink);relink=setTimeout(()=>{S.via=S.cable?'usb':'wifi';S.conn=true;paint()},on?900:1900);paint()}
const ACT={rec:()=>S.rec?stop():start(),
  light:()=>S.light=!S.light,dim:()=>{S.dim=!S.dim;S.ps=S.pq=false},set:()=>S.pcopen=!S.pcopen,pset:()=>{S.ps=!S.ps;S.pq=false},pq:()=>S.pq=!S.pq,login:()=>S.login=!S.login,lan:()=>S.lan=!S.lan,in:()=>setZoom(Math.floor(S.zoom*2+1.001)/2),out:()=>setZoom(Math.ceil(S.zoom*2-1.001)/2),one:()=>setZoom(1),wide:()=>setZoom(.5)};
document.addEventListener('click',e=>{const b=e.target.closest('[data-do]');if(b){touched=true;ACT[b.dataset.do]();paint()}});
let touched=false;
document.addEventListener('click',e=>{const b=e.target.closest('[data-set]');if(!b)return;touched=true;const [k,v]=b.dataset.set.split(':');
  if(S.rec&&(k==='res'||k==='fps')){document.body.classList.add('locked');clearTimeout(lockT);lockT=setTimeout(()=>document.body.classList.remove('locked'),2200);return}
  S[k]=v;paint()});
addEventListener('keydown',e=>{if(e.key==='Escape'&&(S.pcopen||S.ps||S.pq)){S.pcopen=S.ps=S.pq=false;paint()}});
$('.pcset').addEventListener('click',e=>{if(e.target===e.currentTarget){S.pcopen=false;paint()}});
$$('.gl').forEach(g=>g.innerHTML='<i></i><i></i><i></i><i></i>');
const sample=name();put('file2',sample);
function paint(){
  const c=document.body.classList;c.toggle('rec',S.rec);c.toggle('lost',!S.conn);c.toggle('light',S.light);c.toggle('nousb',!S.cable);c.toggle('onair',!S.cable&&S.conn);c.toggle('dimmed',S.dim);c.toggle('pcopen',S.pcopen);c.toggle('psopen',S.ps);c.toggle('pq',S.pq);
  const w=S.via==='wifi',live=w&&S.rec&&S.live==='1080p60'?'1080p30':S.live;
  put('q',`${S.res} · ${S.fps}fps`);put('foot',`${S.rec||S.unsent?T('未送信 ')+size(S.unsent)+' · ':''}${S.conn?T('ライブ映像 ')+live:'ライブ映像なし'}`);
  $$('[data-set]').forEach(b=>{const [k,v]=b.dataset.set.split(':'),on=S[k]===v;b.classList.toggle('on',on);b.setAttribute('aria-pressed',on)});
  $$('[data-tab]').forEach(t=>t.classList.toggle('cur',t.dataset.tab===S.tab));
  for(const k of ['light','dim','login','lan'])$$(`.round[data-do=${k}],.rb[data-do=${k}],.two [data-do=${k}],.tg[data-do=${k}]`).forEach(b=>{b.classList.toggle('on',S[k]);b.setAttribute(b.matches('.tg')?'aria-checked':'aria-pressed',S[k])});
  $$('.gl').forEach(g=>{const m=S[g.dataset.gl],P={off:[50,50],center:[50,50],thirds:[33.33,66.66],golden:[38.2,61.8]}[m];[...g.children].forEach((l,i)=>{const p=P[i%2]+'%';l.style.cssText=(i<2?`top:0;bottom:0;width:1px;left:${p}`:`left:0;right:0;height:1px;top:${p}`)+`;opacity:${m==='off'?0:1}`})});
  $$('[data-conn]').forEach(e=>e.classList.toggle('wifi',w));
  put('time',clock(S.t));put('got',size(S.got));put('unsent',size(S.unsent));put('zoom',zl(S.zoom));put('reclabel',S.rec?'録画停止':'録画開始');
  put('conn',S.conn?'✓ iPhone · '+(w?'Wi‑Fi':'USB'):'再接続中');put('pconn',S.conn?'✓ '+(w?'Wi‑Fi':'USB'):'再接続中');
  put('file',S.file||'録画はまだありません');put('filestate',S.rec?'書き込み中':S.finishing?(S.conn?'仕上げ中':'残りを待っています'):S.saved?'保存しました':'—');
  put('long',clock(6754+performance.now()/1000));
  $$('[data-meter]').forEach(m=>m.style.transform=`scaleX(${S.got+S.unsent?S.got/(S.got+S.unsent):0})`);
  $$('.pz button').forEach(b=>b.classList.toggle('on',Math.abs(S.zoom-b.dataset.z)<.01));
}
/* カメラの揺れ: PC は少し遅れて追いかける。切れると止まる */
const cams={phone:$$('[data-cam=phone]'),pc:$$('[data-cam=pc]')},ph=$('#phone');
let px=0,py=0,cx=0,cy=0,last=performance.now(),acc=0;const hist=[];
addEventListener('pointermove',e=>{px=e.clientX/innerWidth-.5;py=e.clientY/innerHeight-.5},{passive:true});
const scale=z=>1.12*Math.pow(z/.5,.6);
function tf(s){return `translate(${s.x}%,${s.y}%) scale(${s.k})`}
function tick(now){
  const dt=Math.min(.1,(now-last)/1000);last=now;
  if(S.rec){S.t+=dt*S.rate;S.unsent+=rate()*dt*S.rate}
  if(S.conn&&S.unsent>0){const q=Math.min(S.unsent,Math.max(rate()*dt*S.rate,S.unsent*Math.min(1,dt*3)+2e6*dt));S.unsent-=q;S.got+=q}
  if(S.finishing&&S.conn&&S.unsent<2e6){S.got+=S.unsent;S.unsent=0;S.finishing=false;S.saved=true}
  S.z+=(S.zoom-S.z)*(calm?1:Math.min(1,dt*7));
  const home=!$('[data-view=home]').hidden,cli=!$('[data-view=cli]').hidden;
  if(home||cli){
    const k=scale(S.z),lim=(k-1)*22,a=calm?0:1;
    const tx=a*(Math.sin(now/2300)*.5-px*1.6),ty=a*(Math.cos(now/3100)*.4-py*1);
    cx+=(tx-cx)*Math.min(1,dt*4);cy+=(ty-cy)*Math.min(1,dt*4);
    const cl=v=>Math.max(-lim,Math.min(lim,v*Math.min(5,lim))),s={x:cl(cx).toFixed(3),y:cl(cy).toFixed(3),k:k.toFixed(4),at:now};
    if(home){cams.phone.forEach(i=>i.style.transform=tf(s));if(!calm)ph.style.transform=`rotate(${(-cx*1.1).toFixed(2)}deg)`}
    hist.push(s);while(hist.length>1&&hist[1].at<now-150)hist.shift();
    if(S.conn)cams.pc.forEach(i=>i.style.transform=tf(hist[0]));
  }
  acc+=dt;if(acc>.1||S.rate>1){acc=0;paint()}
  requestAnimationFrame(tick);
}
/* 映像: 1 本の動画を、見えている画面だけに描く。PC は約 0.15 秒遅れ、ケーブルを抜くと止まる */
const src=$('#src'),lives=$$('canvas.live'),seen=new Set,ring=Array.from({length:4},()=>Object.assign(document.createElement('canvas'),{width:1280,height:720}));let fi=0;
const blit=(c,i)=>c.getContext('2d').drawImage(i,0,0,1280,720);
const play=()=>src.play().catch(()=>{});
function drawFrame(){
  const pc=[...seen].some(c=>c.dataset.cam==='pc');
  if(pc){blit(ring[fi%4],src);fi++}
  seen.forEach(c=>{if(c.dataset.cam!=='pc')blit(c,src);else if(S.conn)blit(c,fi>3?ring[fi%4]:src)});
}
const ioLive=new IntersectionObserver(es=>{es.forEach(e=>e.isIntersecting?seen.add(e.target):seen.delete(e.target));if(calm)return;if(seen.size)play();else src.pause();if(src.readyState>1)drawFrame()},{rootMargin:'120px'});
// 映像は Pexels の CDN から読む (README「トップの動画」)。読めないときは手元の写真のまま
const VIDEO='https://videos.pexels.com/video-files/37874094/16069086_1280_720_25fps.mp4';
const POSTER='https://images.pexels.com/videos/37874094/4k-female-female-podcaster-interview-37874094.jpeg?auto=compress&w=1280';
if(!calm)src.src=VIDEO;
const poster=new Image;
poster.onload=()=>{if(poster.src===POSTER)put('credit','映像: Mihaela Claudia Puscas / Pexels');if(calm||src.readyState<2)lives.forEach(c=>blit(c,poster))};
poster.onerror=()=>{if(poster.src===POSTER)poster.src='img/photo.webp'};
poster.src=POSTER;
lives.forEach(c=>ioLive.observe(c));
if(!calm){
  if(src.requestVideoFrameCallback){const f=()=>{drawFrame();src.requestVideoFrameCallback(f)};src.requestVideoFrameCallback(f)}
  else setInterval(()=>{if(!src.paused&&src.readyState>1)drawFrame()},40);
  document.addEventListener('pointerdown',()=>{if(src.paused&&seen.size)play()});
}
/* ケーブル: 点をつないだひも。端のプラグをつかんで抜き差しする */
const drawCable=(()=>{
const plug=$('#plug'),phone=$('#phone'),stage=$('#stage'),phint=$('#plughint');
const BODY=46,OUT=40,N=26; // プラグの長さ (差し込むと 12px 入る)・抜けるまでの引き・点の数
let P=[],seg1=1,port={x:0,y:0},root={x:0,y:0},floorY=0,box={w:0,l:0,r:0},off={x:0,y:0},mode='in',grab=null,ang=0,loopId=0,quiet=0,used=false,lastX=0;
const home=()=>({x:port.x,y:port.y+BODY-2});
function at(el){let x=0,y=0;for(let e=el;e&&e!==stage;e=e.offsetParent){x+=e.offsetLeft;y+=e.offsetTop}return{x,y,w:el.offsetWidth,h:el.offsetHeight}}
function drawCable(){ // 置き場所を測り直す
  const w=stage.clientWidth;if(!w)return;
  const ph=at(phone),pc=at($('.pcin')),narrow=matchMedia('(max-width:700px)').matches;
  if(box.w===w&&Math.abs(port.y-ph.y-ph.h)<1)return wake();
  port={x:ph.x+ph.w/2,y:ph.y+ph.h};root={x:pc.x+pc.w*(narrow?.1:.38),y:pc.y+pc.h};floorY=stage.clientHeight-10;box={w,l:ph.x,r:ph.x+ph.w};
  const h=home(),e=mode==='in'?h:{x:Math.min(port.x,w-70)-60,y:floorY};
  seg1=(Math.hypot(h.x-root.x,h.y-root.y)+(narrow?90:60))/(N-1);
  P=Array.from({length:N},(_,i)=>{const t=i/(N-1),x=mix(root.x,e.x,t),y=mix(root.y,e.y,t)+Math.sin(t*Math.PI)*60;return{x,y,px:x,py:y}});
  for(let i=0;i<240;i++)step();
  $('.cp').setAttribute('x',root.x-15);$('.cp').setAttribute('y',root.y-3);
  const tight=port.x+112>w;
  phint.style.transform=`translate(${tight?port.x-40:port.x+34}px,${port.y+(tight&&!narrow?54:18)}px)${tight?' translateX(-100%)':''}`;
  render();wake();
}
function hold(){ // プラグの付け根の位置。null なら落ちるにまかせる
  const h=home();
  if(mode==='in'){if(!grab){off.x*=.8;off.y*=.8}return{x:h.x+off.x,y:h.y+off.y}}
  if(mode==='free')return null;
  let t;
  if(mode==='auto'){const q=P[N-1],far=Math.abs(q.x-h.x)>8,g={x:h.x,y:far?h.y+34:h.y};t={x:q.x+(g.x-q.x)*.11,y:q.y+(g.y-q.y)*.16}}
  else t={x:grab.x+grab.dx,y:grab.y+grab.dy};
  t.x=Math.min(box.w-14,Math.max(14,t.x));t.y=Math.min(floorY,t.y);
  if(t.x>box.l-14&&t.x<box.r+14)t.y=Math.max(t.y,port.y+BODY+12); // iPhone の下の面に当たる
  const d=Math.hypot(t.x-root.x,t.y-root.y),m=seg1*(N-1)*.985;if(d>m){t.x=root.x+(t.x-root.x)*m/d;t.y=root.y+(t.y-root.y)*m/d}
  return t;
}
function step(){
  const t=hold();let e=0;
  for(const p of P){let vx=(p.x-p.px)*.93,vy=(p.y-p.py)*.95;const v=Math.hypot(vx,vy);if(v>5){vx*=5/v;vy*=5/v}p.px=p.x;p.py=p.y;p.x+=vx;p.y+=vy+.16;
    if(p.y>=floorY){p.y=floorY;p.px=p.x-vx*.4;p.py=p.y}}
  for(let k=0;k<30;k++){
    P[0].x=root.x;P[0].y=root.y;if(t){P[N-1].x=t.x;P[N-1].y=t.y}
    for(let i=0;i<N-1;i++){const a=P[i],b=P[i+1],dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy)||1,f=(d-seg1)/d;
      const wa=i?1:0,wb=i<N-2?1:t?0:.3,q=f/((wa+wb)||1);a.x+=dx*q*wa;a.y+=dy*q*wa;b.x-=dx*q*wb;b.y-=dy*q*wb}
    // 曲がりすぎない (折れ目を作らない)
    for(let i=0;i<N-2;i++){const a=P[i],b=P[i+2],dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy)||.01,m=seg1*1.86;if(d<m){const f=(d-m)/d*.35,wa=i?1:0,wb=i<N-3?1:t?0:.3;const ax=dx*f*wa/2,ay=dy*f*wa/2,bx=dx*f*wb/2,by=dy*f*wb/2;a.x+=ax;a.y+=ay;a.px+=ax*.8;a.py+=ay*.8;b.x-=bx;b.y-=by;b.px-=bx*.8;b.py-=by*.8}}
    for(const p of P)if(p.y>floorY)p.y=floorY;
  }
  for(const p of P)e=Math.max(e,Math.abs(p.x-p.px)+Math.abs(p.y-p.py));
  // プラグの向き。0 が上向き
  const z=P[N-1],y=P[N-3],lie=floorY-z.y<BODY+12,dir=Math.atan2(z.x-y.x,-(z.y-y.y)),goal=mode==='free'?lie?(z.x<P[N-4].x?-1:1)*Math.PI/2:dir:mode==='in'?0:Math.max(-.5,Math.min(.5,(z.x-lastX)*.12));lastX=z.x;
  let da=goal-ang;da=Math.atan2(Math.sin(da),Math.cos(da));ang+=da*(mode==='free'?.09:.14);
  return e+Math.abs(da);
}
function render(){
  let d=`M${P[0].x.toFixed(1)} ${P[0].y.toFixed(1)}`;
  for(let i=1;i<N-1;i++){const a=P[i],b=P[i+1];d+=` Q${a.x.toFixed(1)} ${a.y.toFixed(1)} ${((a.x+b.x)/2).toFixed(1)} ${((a.y+b.y)/2).toFixed(1)}`}
  const z=P[N-1];d+=` L${z.x.toFixed(1)} ${z.y.toFixed(1)}`;
  $('.cb').setAttribute('d',d);$('.cf').setAttribute('d',d);
  plug.style.transform=`translate(${z.x.toFixed(1)}px,${z.y.toFixed(1)}px) rotate(${ang.toFixed(3)}rad)`;
  phone.style.translate=mode==='in'&&off.y>0?`0 ${(off.y*.25).toFixed(1)}px`:'';
}
let prev=0,acc=0;
function loop(t){
  if(!stage.clientWidth){loopId=0;return}
  acc+=Math.min(50,t-prev);prev=t;let e=9;
  while(acc>=8.34){acc-=8.34;e=step();if(mode==='held'||mode==='auto')reach()}
  render();quiet=e<.12&&!grab&&mode!=='auto'?quiet+1:0;
  loopId=quiet>40?0:requestAnimationFrame(loop);
}
function wake(){quiet=0;if(!loopId&&P.length){prev=performance.now();acc=0;loopId=requestAnimationFrame(loop)}}
function reach(){ // 差し込み口に近づいたら吸いつく
  const z=P[N-1],gx=Math.abs(z.x-port.x),gy=z.y-BODY-port.y,near=gx<34&&gy<46;
  stage.classList.toggle('near',near);
  if(gx<15&&gy<17){const h=home();off={x:z.x-h.x,y:z.y-h.y};mode='in';endGrab();stage.classList.remove('near');link(true);say2();
    if(navigator.vibrate)navigator.vibrate(12);if(!calm)phone.animate({translate:['0 0','0 -6px','0 0']},{duration:240,easing:'ease-out'})}
}
function say2(){plug.setAttribute('aria-label',T(S.cable?'ケーブルを抜く':'ケーブルを挿す'));phint.textContent=T(S.cable?'引き抜く':'ここに挿す');phint.style.opacity=S.cable&&used?0:1}
function pull(){mode='held';off={x:0,y:0};used=true;link(false);say2();if(navigator.vibrate)navigator.vibrate(8)}
function endGrab(){if(grab&&plug.hasPointerCapture(grab.id))plug.releasePointerCapture(grab.id);grab=null;plug.classList.remove('held')}
const pos=e=>{const r=stage.getBoundingClientRect();return{x:e.clientX-r.left,y:e.clientY-r.top}};
plug.addEventListener('pointerdown',e=>{if(e.button)return;e.preventDefault();touched=true;plug.setPointerCapture(e.pointerId);
  const p=pos(e),z=P[N-1];grab={id:e.pointerId,x:p.x,y:p.y,sx:p.x,sy:p.y,dx:z.x-p.x,dy:z.y-p.y,moved:false};
  if(mode!=='in'){mode='held';grab.dy=Math.min(40,Math.max(grab.dy,18));grab.dx=0}plug.classList.add('held');wake()});
plug.addEventListener('pointermove',e=>{if(!grab||e.pointerId!==grab.id)return;const p=pos(e);grab.x=p.x;grab.y=p.y;
  const dx=p.x-grab.sx,dy=p.y-grab.sy;if(Math.hypot(dx,dy)>6)grab.moved=true;
  if(mode==='in'){if(dy>OUT)pull();else off={x:Math.max(-3,Math.min(3,dx*.06)),y:Math.max(0,dy*.28)}}
  wake()});
const drop=e=>{if(!grab||e.pointerId!==grab.id)return;const tap=!grab.moved&&e.type==='pointerup',was=mode;endGrab();stage.classList.remove('near');
  if(was==='held'){const z=P[N-1];mode=tap||Math.abs(z.x-port.x)<40&&z.y-BODY-port.y<24?'auto':'free'}
  else if(tap){pull();mode='free'}wake()};
plug.addEventListener('pointerup',drop);plug.addEventListener('pointercancel',drop);
plug.addEventListener('click',e=>{if(e.detail)return;touched=true;if(mode==='in'){pull();mode='free'}else mode='auto';wake()}); // キーボード
plug.addEventListener('dragstart',e=>e.preventDefault());
say2();new ResizeObserver(drawCable).observe(stage);return drawCable})();

/* ---- しくみ: スクロールで iPhone → PC → 録画と通話 ---- */
const flow=$('#flow'),cv=$('#canvas'),fA=$('#fA'),fB=$('#fB'),lis=$$('#flowsteps li');
const mix=(a,b,t)=>a+(b-a)*t,ease=t=>t<.5?4*t*t*t:1-Math.pow(-2*t+2,3)/2,cut=(v,a,b)=>Math.min(1,Math.max(0,(v-a)/(b-a)));
function flowDraw(){
  const W=cv.clientWidth,H=cv.clientHeight;if(!W)return;
  const r=flow.getBoundingClientRect(),span=r.height-innerHeight,p=calm?1:Math.min(1,Math.max(0,-r.top/span));
  const p1=ease(cut(p,.18,.46)),p2=ease(cut(p,.6,.88));
  const fit=(w,h,a)=>w/a>h?[h*a,h]:[w,w/a];
  const [pw,phh]=fit(W*.8,H*.98,402/850),[sw,sh]=fit(W,H*.9,16/9.6),[tw,th]=fit(W*(W<420?.86:.74),H*.49,16/9.6);
  const rect=(el,x2,y2)=>{const w=mix(mix(pw,sw,p1),tw,p2),h=mix(mix(phh,sh,p1),th,p2);
    el.style.cssText=`width:${w}px;height:${h}px;left:${mix((W-w)/2,x2,p2)}px;top:${mix((H-h)/2,y2,p2)}px;border-radius:${mix(mix(pw*.15,26,p1),24,p2)}px;padding:${mix(10,8,p1)}px`;
    el.lastElementChild.style.cssText=`opacity:${cut(p2,.6,1)}`};
  rect(fB,W-tw,H-th);rect(fA,0,0);
  const at=p2>.5?2:p1>.5?1:0,seg=[cut(p,0,.32),cut(p,.32,.74),cut(p,.74,1)];
  lis.forEach((l,i)=>{l.classList.toggle('on',calm||i===at);l.style.setProperty('--p',seg[i])});
}
/* 更新履歴の線 */
const tl=$('#tl');
function onScroll(){
  if(!$('[data-view=home]').hidden)flowDraw();
  if(!$('[data-view=updates]').hidden){const r=tl.getBoundingClientRect();tl.style.setProperty('--p',calm?1:Math.min(1,Math.max(.04,(innerHeight*.6-r.top)/r.height)))}
  if(!$('[data-view=guide]').hidden){let cur=null;$$('.doc section').forEach(s=>{if(!cur||s.getBoundingClientRect().top<innerHeight*.35)cur=s});$$('.toc a').forEach(a=>{const on=a.hash==='#'+cur.id;if(on&&!a.classList.contains('on')&&innerWidth<=900){const t=a.parentElement;t.scrollTo({left:a.offsetLeft-t.clientWidth/2+a.offsetWidth/2,behavior:'smooth'})}a.classList.toggle('on',on)})}
}
addEventListener('scroll',onScroll,{passive:true});const roFlow=new ResizeObserver(onScroll);roFlow.observe(cv);

/* ---- 動くつまみ ---- */
const knobs=[];
function seg(el,key,fn){
  const k=document.createElement('span');k.className='knob';k.setAttribute('aria-hidden','true');el.prepend(k);
  const move=()=>{const o=$('.on',el);k.style.width=o.offsetWidth+'px';k.style.transform=`translateX(${o.offsetLeft}px)`};
  el.pick=v=>{$$('button',el).forEach(b=>{const on=b.dataset[key]===v;b.classList.toggle('on',on);b.setAttribute('aria-pressed',on)});move()};
  el.addEventListener('click',e=>{const b=e.target.closest('button');if(b){el.pick(b.dataset[key]);fn(b.dataset[key])}});
  const ro=new ResizeObserver(move);ro.observe(el);knobs.push(ro);el.pick($('.on',el).dataset[key]);
}
const G={center:[[50],[50]],thirds:[[33.33,66.66],[33.33,66.66]],golden:[[38.2,61.8],[38.2,61.8]]},lines=$('.lines');
lines.innerHTML='<i></i><i></i><i></i><i></i>';
const guide=g=>{const [v,h]=G[g],l=lines.children;[0,1].forEach(i=>{l[i].style.cssText=`top:0;bottom:0;width:1.5px;left:${v[i]??v[0]}%`;l[i+2].style.cssText=`left:0;right:0;height:1.5px;top:${h[i]??h[0]}%`})};
guide('thirds');seg($('#guideSeg'),'g',guide);
const stand=$('#standView');seg($('#standSeg'),'s',s=>stand.dataset.s=s);
const setOs=o=>{$$('[data-osp]').forEach(p=>p.hidden=p.dataset.osp!==o);$$('.ostabs').forEach(t=>t.pick(o))};
$$('.ostabs').forEach(t=>seg(t,'os',setOs));
const ua=navigator.userAgent;setOs(/Windows/.test(ua)?'win':/Linux/.test(ua)&&!/Android/.test(ua)?'linux':'mac');
seg($('#connSeg'),'c',c=>{$('#connScene').dataset.c=c;$$('[data-cp]').forEach(p=>p.hidden=p.dataset.cp!==c)});

/* 6 桁 */
const six=$('#six'),roll=c=>[...c].forEach((d,i)=>{six.children[i].firstChild.style.cssText=`transform:translateY(${-d*10}%);transition-delay:${i*70}ms`});
six.innerHTML='<span><b>0<br>1<br>2<br>3<br>4<br>5<br>6<br>7<br>8<br>9</b></span>'.repeat(6);
roll('482913');if(!calm)setInterval(()=>{if(!document.hidden)roll(String(Math.random()*1e6|0).padStart(6,'0'))},3600);

/* ズームを試す */
const zt=$('#zoomtry');let zz=1;
const zset=z=>{zz=Math.min(5,Math.max(.5,z));$('canvas',zt).style.transform=`scale(${Math.pow(zz/.5,.6)})`;$('#ztv').textContent=zl(zz)};zset(1);
const zkey=k=>{if(k==='+'||k==='='||k===';')zset(Math.floor(zz*2+1.001)/2);else if(k==='-')zset(Math.ceil(zz*2-1.001)/2);else if(k==='0')zset(1);else return false;const b=$(`[data-zk="${k==='='||k===';'?'+':k}"]`);b.classList.add('hit');setTimeout(()=>b.classList.remove('hit'),130);return true};
zt.addEventListener('wheel',e=>{if(document.activeElement===zt||e.ctrlKey){e.preventDefault();zset(zz*Math.exp(-e.deltaY*.004))}},{passive:false});
zt.addEventListener('keydown',e=>{if(!e.metaKey&&!e.ctrlKey&&zkey(e.key))e.preventDefault()});
$$('[data-zk]').forEach(b=>b.addEventListener('click',()=>zkey(b.dataset.zk)));
let pd=0;const fingers=e=>Math.hypot(e.touches[0].clientX-e.touches[1].clientX,e.touches[0].clientY-e.touches[1].clientY);
zt.addEventListener('touchmove',e=>{if(e.touches.length===2){e.preventDefault();const d=fingers(e);if(pd)zset(zz*d/pd);pd=d}},{passive:false});zt.addEventListener('touchend',()=>pd=0);

/* ---- ターミナル (返事の文は本物の mado と同じ) ---- */
const HELP=EN?EN.help:`使い方: mado <コマンド>

  open               Mado を開く
  status             つながりと録画の状態
  record             録画を始める
  record 30m         30 分録画して止める (90s・10m・1h)
  stop               録画を止めて、ファイルの場所を出す
  zoom 2             2× にする
  camera front|back  前面・背面
  light on|off       ライト
  list               新しい録画 10 本
  help / --version   使い方・バージョン

  --json             結果を JSON で出す`;
const NAMES=['open','status','record','stop','zoom','camera','light','list','help'];
const log=$('#tlog'),tin=$('#tin'),DIR='/Users/me/Movies/Mado/',hist2=[],files=[];let busy=false,hi=0;
const say=(t,c='')=>{const d=document.createElement('div');d.className=c;d.textContent=T(t);log.append(d);log.scrollTop=1e9;return d};
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=f=>new Promise(r=>{const i=setInterval(()=>{if(f()){clearInterval(i);r()}},80)});
const dur=s=>{const m=/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i.exec(s||'');return m&&s?(+m[1]||0)*3600+(+m[2]||0)*60+(+m[3]||0):0};
async function finish(line){stop();line.textContent=T('録画を止めています');await wait(500);line.textContent=T('ファイルを仕上げています');await until(()=>S.saved);line.textContent=`${T('保存しました')} (${clock(S.t)})`;files.unshift([clock(S.t),DIR+S.file]);return DIR+S.file}
async function run(src){
  const all=src.trim().split(/\s+/).filter(Boolean),json=all.includes('--json'),a=all.filter(x=>x!=='--json');
  if(!a.length)return;say(src.trim(),'in');if(a[0]==='clear'){log.textContent='';return}
  if(a[0]!=='mado'){say(`command not found: ${a[0]}`,'er');return}
  const [,c='open',v]=a,out=(t,j)=>say(json?JSON.stringify({ok:true,...j}):t);
  const bad=m=>json?say(JSON.stringify({ok:false,error:'usage',message:m})):say(m,'er');
  if(c==='help'||c==='-h'||c==='--help')return out(HELP,{help:HELP});
  if(c==='--version')return out('1.1.0',{version:'1.1.0'});
  if(c==='open')return out('Mado を開きました',{opened:true});
  await until(()=>S.conn);
  if(c==='status')return out(`iPhone (${S.via==='wifi'?'Wi-Fi':'USB'})\n${S.rec?T('録画中 ')+clock(S.t):T('録画していません')}\n${T('ズーム')} ${zl(S.zoom)}`,{connected:true,recording:S.rec,device:'iPhone',transport:S.via==='wifi'?'wifi':'usb',elapsed:S.rec?Math.round(S.t):null,zoom:S.zoom,camera:'back',light:S.light,pendingBytes:0});
  if(c==='zoom'){const z=+v;if(!(z>=.1&&z<=20))return bad('倍率は 0.1〜20 の数字で書きます');if(z<.5||z>5)return bad('使えるのは 0.5×〜5× です');setZoom(z);await wait(500);return out(zl(z),{zoom:z})}
  if(c==='light'){if(v!=='on'&&v!=='off')return bad('on / off のどれかを書きます');S.light=v==='on';return out(S.light?'ライト オン':'ライト オフ',{light:S.light})}
  if(c==='camera'){if(v!=='front'&&v!=='back')return bad('front / back のどれかを書きます');return out(v==='front'?'前面':'背面',{camera:v})}
  if(c==='list')return out(files.length?files.slice(0,10).map(f=>f.join('  ')).join('\n'):'録画はまだありません',{recordings:files.slice(0,10).map(f=>({path:f[1]}))});
  if(c==='stop'){if(!S.rec)return out('録画していません',{recording:false,already:true,files:[]});const l=say('','er'),p=await finish(l);return out(p,{recording:false,files:[{path:p}]})}
  if(c==='record'){
    const s=dur(v);if(v&&!s)return bad('時間は 90s・10m・1h のように書きます');
    if(S.rec)return out(T('もう録画中です ')+clock(S.t),{recording:true,already:true});
    start();if(!s)return out('録画を始めました',{recording:true,already:false});
    S.rate=Math.max(1,s/6);const l=say('','er');
    await new Promise(r=>{const i=setInterval(()=>{l.textContent=`${T('録画中 ')}${clock(Math.min(S.t,s))} / ${clock(s)}`;if(S.t>=s||!S.rec){clearInterval(i);r()}},50)});
    if(S.rec)S.t=s;const p=await finish(l);if(s>6)say(EN?`(${v} is shortened to 6 seconds here)`:`(ここでは ${v} を 6 秒に縮めています)`,'er');return out(p,{recording:false,files:[{path:p}],stoppedBy:'timer'})}
  const near=NAMES.find(n=>n.startsWith(c.slice(0,2)));bad(EN?`Unknown command: ${c}. ${near?`Did you mean mado ${near}?`:'Run mado help for usage'}`:`「${c}」というコマンドはありません。${near?`mado ${near} ですか？`:'mado help で使い方を出します'}`);
}
async function go(s){if(busy||!s.trim())return;busy=true;touched=true;hist2.unshift(s);hi=0;tin.value='';$('#tgo').disabled=true;try{await run(s)}finally{busy=false;$('#tgo').disabled=false;paint()}}
$('#tform').addEventListener('submit',e=>{e.preventDefault();go(tin.value||tin.placeholder)});
tin.addEventListener('keydown',e=>{if(e.key==='ArrowUp'||e.key==='ArrowDown'){e.preventDefault();hi=Math.max(0,Math.min(hist2.length,hi+(e.key==='ArrowUp'?1:-1)));tin.value=hi?hist2[hi-1]:''}if(e.key==='c'&&e.ctrlKey&&S.rec){e.preventDefault();stop()}});
$('#chips').innerHTML=['mado record 30m','mado stop','mado zoom 2','mado zoom 0.5','mado light on','mado light off','mado status','mado status --json','mado list'].map(c=>`<button>${c}</button>`).join('');
$('#chips').addEventListener('click',async e=>{const b=e.target.closest('button');if(!b||busy)return;if(!calm)for(let i=1;i<=b.textContent.length;i++){tin.value=b.textContent.slice(0,i);await wait(18)}go(b.textContent)});
say('開いている Mado につながります。下に打つか、コマンドを選んでください。','er');
$('#cmds').innerHTML=[['mado open','Mado を開く。開いていれば前に出す'],['mado status','つながり、録画中か、経過時間、倍率'],['mado record','録画を始める'],['mado record 30m','30 分録って止め、ファイルの場所を出す。90s・10m・1h'],['mado stop','録画を止めて、ファイルの場所を出す'],['mado zoom 2','2× にする'],['mado camera front|back','前面・背面'],['mado light on|off','ライト'],['mado list','新しい録画 10 本'],['--json','付けると、結果が JSON になる']].map(([a,b])=>`<div><dt>${esc(a)}</dt><dd>${b}</dd></div>`).join('');
$('#recipes').innerHTML=[['録って、そのまま開く','録り終わると場所が出るので、次のコマンドに渡せます。','open "$(mado record 10m)"'],['毎朝 9 時に 30 分','Mac や Linux の crontab に 1 行。PC と Mado は開いたままに。','0 9 * * * /usr/local/bin/mado record 30m'],['Stream Deck のボタンに','始めるボタンと止めるボタンに、1 つずつ。','mado record\nmado stop']].map(([t,p,c])=>`<div><h3>${t}</h3><p>${p}</p><code class="copy">${esc(c)}</code></div>`).join('');
tr($('#cmds'));tr($('#recipes'));
$$('.copy').forEach(c=>{const t=c.textContent,b=document.createElement('button');b.type='button';b.textContent=T('コピー');c.textContent='';const s=document.createElement('span');s.textContent=t;c.append(s,b);b.addEventListener('click',()=>navigator.clipboard.writeText(t).then(()=>{b.textContent=T('コピーしました');setTimeout(()=>b.textContent=T('コピー'),1400)}).catch(()=>{getSelection().selectAllChildren(s)}))});

/* ---- 更新履歴 ---- */
const PRE=document.documentElement.dataset.pre==='1';
const VERS=[['1.1.0',PRE?'審査中':'2027.1.2',PRE?'まもなく':'',[['new','ズーム','iPhone は 2 本指、PC はホイール・トラックパッド・キーで'],['new','ガイド線と水平','中央・3分割・黄金比。録画には入りません'],['new','撮影画面から画質を変更','解像度と fps を右上のボタンで'],['new','コマンド mado','mado record 30m のように、ターミナルから'],['new','6 桁の確認と暗号化','Wi‑Fi で初めてつなぐとき、iPhone に出る数字を PC に入力'],['new','つながっていないときの画面','マーク・画像・グリーンバックから'],['chg','iPhone の見た目','撮影画面と設定を Liquid Glass に'],['chg','ほかの PC から開く画面','設定でオンにしたときだけ開けるように'],['chg','iPhone と PC の両方を更新','片方が前の版だと、USB でだけつながります']]],
['1.0.2','2026.12.12','',[['fix','ライブ映像が止まる','iPhone のアプリをホームに戻して開き直したとき'],['fix','ライブ映像の画質','録画の設定より高い画質でも、選んだとおりに (録画していないとき)'],['fix','画質が切り替わるとき','レンズの音と、一瞬暗くなるのをなくしました']]],
['1.0.1','2026.12.5','',[['fix','録画が壊れて見える','ffmpeg が無い PC でも、普通の mp4 で保存']]],
['1.0.0','2026.12.5','最初の版',[['new','PC に録画','最大 4K・60fps'],['new','Webカメラ','Mac は「Mado」カメラ、ほかは OBS から'],['new','Mac・Windows・Linux','Windows と Linux はベータ'],['new','App Store で公開','iPhone アプリは 12 月 6 日から']]]];
const TAG={new:'新機能',fix:'修正',chg:'変更'};
const vers=f=>{tl.innerHTML=(f==='all'?`<div class="ver"><div class="vh"><h2>これから</h2></div><ul><li><b>予定</b><div><strong>複数の iPhone を同時に</strong><p>1 台の PC で、まとめて録画・表示</p></div></li><li><b>予定</b><div><strong>クラウドに保存</strong><p>録画を Google Drive などへ自動で</p></div></li></ul></div>`:'')+VERS.map(([v,d,n,l])=>[v,d,n,l.filter(x=>f==='all'||x[0]===f)]).filter(x=>x[3].length).map(([v,d,n,l])=>`<div class="ver"><div class="vh"><strong>${v}</strong><time>${d}</time>${n?`<span class="chip">${n}</span>`:''}</div><div><ul>${l.map(([t,a,b])=>`<li><b class="${t}">${TAG[t]}</b><div><strong>${a}</strong><p>${b}</p></div></li>`).join('')}</ul><a href="https://github.com/yamamotoxqx/mado/releases/tag/v${v}">GitHub で見る</a></div></div>`).join('');tr(tl)};
vers('all');seg($('#upSeg'),'f',f=>{vers(f);onScroll()});

/* ---- ページの切り替え ---- */
const pill=$('#pill'),views=$$('[data-view]');
function movePill(){const a=$('#nav a[aria-current]');pill.style.opacity=a?1:0;if(a){pill.style.width=a.offsetWidth+'px';pill.style.transform=`translateX(${a.offsetLeft}px)`}}
function show(first){
  const h=location.hash.slice(1).replace(/^support$/,'guide-help'),v=views.find(x=>x.dataset.view===h.split('-')[0])||views[0],same=!v.hidden;
  const apply=()=>{if(v.dataset.view==='cli'&&!touched){S.rec=false;S.t=S.got=S.unsent=0;S.file='';touched=true;paint()}views.forEach(x=>x.hidden=x!==v);$$('#nav a').forEach(a=>a.hash==='#'+v.dataset.view?a.setAttribute('aria-current','page'):a.removeAttribute('aria-current'));movePill();
    const t=h.includes('-')&&document.getElementById(h);if(t)t.scrollIntoView({behavior:same&&!first&&!calm?'smooth':'instant'});else scrollTo({top:0,behavior:'instant'});drawCable();onScroll()};
  if(first||same||calm||!document.startViewTransition)apply();else document.startViewTransition(apply);
}
addEventListener('hashchange',()=>show(false));const roNav=new ResizeObserver(movePill);roNav.observe($('#nav'));
if(EN||new URLSearchParams(location.search).get('lang'))$$('a[data-keep-lang]').forEach(a=>{const q=new URLSearchParams(location.search).get('lang');if(q)a.setAttribute('href',a.dataset.keepLang+'?lang='+q)});
$$('.lang a').forEach(a=>a.addEventListener('click',()=>a.setAttribute('href','?lang='+a.dataset.to+location.hash))); // 見ているページのまま切り替える
put('version',VERSION?'Mado '+VERSION:'');
show(true);paint();requestAnimationFrame(tick);
if(!calm)setTimeout(()=>{if(!touched&&!views[0].hidden){start();paint()}},1700);
document.fonts?.ready.then(()=>{movePill();$$('.seg.live').forEach(s=>{const k=$('.knob',s),o=$('.on',s);k.style.width=o.offsetWidth+'px';k.style.transform=`translateX(${o.offsetLeft}px)`})});
}
