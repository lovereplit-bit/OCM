// Новогоднее оформление: снег на фоне и снежные шапки на верхних кнопках и круге Лири.
// Наклонить телефон — шапки осыпаются. Когда снега накопилось много, поднимается ветер, всё сдувает и начинается заново.
(()=>{
const O=window.OCM,S=O.S;
const FULL=240000;                                  // мс до полной шапки
const season=()=>{const d=new Date(),m=d.getMonth(),n=d.getDate();return window.__winter===true||m===11||(m===0&&n<=14)};
const wanted=()=>season()&&S.opts.winter!==false;
const TARGETS=['.top-menu-btn','.top-right-pill','.liry-ring'];
let cv=null,cx=null,W=0,H=0,flakes=[],loose=[],boxes=[],level=0,wind=0,raf=0,last=0,scan=0,shedAt=0;
const rnd=(a,b)=>a+Math.random()*(b-a);
const flake=top=>({x:rnd(0,W),y:top?rnd(-H,0):rnd(0,H),r:rnd(1,2.7),v:rnd(14,34),p:rnd(0,6.28),s:rnd(.4,1.1)});
function size(){
  if(!cv)return;const d=Math.min(1.5,window.devicePixelRatio||1);
  W=window.innerWidth;H=window.innerHeight;cv.width=W*d;cv.height=H*d;cx.setTransform(d,0,0,d,0,0);
  flakes=Array.from({length:Math.round(Math.min(56,W*H/6500))},()=>flake(false));
}
function measure(){
  boxes=[];
  for(const q of TARGETS){
    const e=document.querySelector(q);if(!e)continue;
    const r=e.getBoundingClientRect();if(!r.width||r.bottom<0||r.top>H)continue;
    const at=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
    if(!at||!(e===at||e.contains(at)))continue;          // кнопка сейчас закрыта окном
    boxes.push({l:r.left,t:r.top,w:r.width,h:r.height});
  }
}
// верхний край круглой кнопки или «таблетки»
const edge=(b,x)=>{const r=Math.min(b.w,b.h)/2,dx=x<b.l+r?b.l+r-x:x>b.l+b.w-r?x-(b.l+b.w-r):0;return b.t+r-Math.sqrt(Math.max(0,r*r-dx*dx))};
function cap(b,dark){
  const r=Math.min(b.w,b.h)/2,a=b.l+r*.28,z=b.l+b.w-r*.28,max=Math.min(9,b.h*.16);
  if(level<.02)return;
  const pts=[];for(let x=a;x<=z;x+=2.5){const k=Math.sin(Math.PI*(x-a)/(z-a));pts.push([x,edge(b,x),Math.pow(Math.max(0,k),.55)*max*Math.min(1,level*1.25)*(.78+.22*Math.sin(x*.31+b.l))])}
  cx.beginPath();cx.moveTo(pts[0][0],pts[0][1]+1);
  for(const p of pts)cx.lineTo(p[0],p[1]-p[2]);
  for(let i=pts.length-1;i>=0;i--)cx.lineTo(pts[i][0],pts[i][1]+1.5+Math.max(0,Math.sin(pts[i][0]*.55))*level*2.2);
  cx.closePath();cx.fillStyle=dark?'#eef3f8':'#fff';cx.fill();
  cx.strokeStyle=dark?'rgba(255,255,255,.35)':'rgba(122,150,184,.55)';cx.lineWidth=1;cx.stroke();
}
function burst(vx,vy){
  if(level>.05)for(const b of boxes){const n=Math.round(level*26*Math.min(2,b.w/48));
    for(let i=0;i<n;i++){const x=b.l+rnd(4,b.w-4);loose.push({x,y:edge(b,x)-rnd(0,level*7),vx:vx+rnd(-28,28),vy:vy+rnd(-40,10),r:rnd(1.4,3.4),a:1})}}
  level=0;
}
function frame(t){
  raf=requestAnimationFrame(frame);
  if(t-last<32)return;                                  // 30 кадров в секунду хватает снегу
  const dt=Math.min(.08,(t-last)/1000||.033);last=t;
  if(t-scan>600){scan=t;measure()}
  if(!wind){level=Math.min(1,level+dt*1000/FULL);if(level>=1){wind=5;burst(170,-30)}}
  else wind=Math.max(0,wind-dt);
  const gust=wind?Math.sin(Math.PI*(5-wind)/5)*260:0,dark=document.documentElement.dataset.theme!=='light';
  cx.clearRect(0,0,W,H);
  cx.fillStyle=dark?'rgba(226,234,244,.55)':'rgba(138,166,198,.5)';
  cx.beginPath();
  for(const f of flakes){
    f.p+=dt*f.s;f.y+=f.v*dt*(1+gust/300);f.x+=(Math.sin(f.p)*9+gust*(.5+f.r/4))*dt;
    if(f.y>H+4){Object.assign(f,flake(true));f.y=-4}
    if(f.x>W+4)f.x=-4;else if(f.x<-4)f.x=W+4;
    cx.moveTo(f.x+f.r,f.y);cx.arc(f.x,f.y,f.r,0,6.29);
  }
  cx.fill();
  // сугроб у нижнего края растёт вместе с шапками
  if(level>.04){cx.beginPath();cx.moveTo(0,H);for(let x=0;x<=W+12;x+=12)cx.lineTo(x,H-level*9*(1+.45*Math.sin(x*.047)+.3*Math.sin(x*.013+2)));cx.lineTo(W,H);cx.closePath();
    cx.fillStyle=dark?'rgba(232,239,247,.8)':'rgba(214,226,240,.85)';cx.fill()}
  for(const b of boxes)cap(b,dark);
  if(loose.length){
    cx.fillStyle=dark?'#eef3f8':'rgba(150,176,206,.85)';
    loose=loose.filter(p=>{p.vy+=260*dt;p.vx+=gust*dt*1.6;p.x+=p.vx*dt;p.y+=p.vy*dt;p.a-=dt*.45;
      if(p.a<=0||p.y>H+6||p.x>W+8)return false;cx.globalAlpha=Math.min(1,p.a*1.6);cx.beginPath();cx.arc(p.x,p.y,p.r,0,6.29);cx.fill();return true});
    cx.globalAlpha=1;
  }
}
// сильный наклон или телефон вверх ногами: снег осыпается
function motion(e){
  const g=e.accelerationIncludingGravity;if(!g||g.x==null||!cv)return;
  if((Math.abs(g.x)>6.2||g.y<-4)&&level>.08&&Date.now()-shedAt>1500){shedAt=Date.now();burst(g.x>0?-60:60,20)}
}
function stop(){cancelAnimationFrame(raf);raf=0;if(cv){cv.remove();cv=null;cx=null}loose=[];window.removeEventListener('devicemotion',motion)}
function start(){
  if(cv)return;
  cv=document.createElement('canvas');cv.id='winter';cv.setAttribute('aria-hidden','true');document.body.append(cv);
  cx=cv.getContext('2d');size();last=0;scan=0;
  window.addEventListener('devicemotion',motion,{passive:true});
  raf=requestAnimationFrame(frame);
}
function sync(){if(wanted()&&!document.hidden&&!matchMedia('(prefers-reduced-data: reduce)').matches)start();else stop()}
window.addEventListener('resize',()=>{if(cv){size();scan=0}});
document.addEventListener('visibilitychange',sync);
O.winter={sync,season,state:()=>({on:!!cv,level,boxes:boxes.length,wind}),fill:v=>{level=v},shake:()=>burst(60,0)};
setTimeout(sync,900);
setInterval(sync,3600000);
})();
