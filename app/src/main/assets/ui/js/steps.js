// «Что делает Лири»: только названия шагов, нажал — подробности открылись под строкой. В ленте чата этого нет.
(function(){
const O=window.OCM,h=O.h,S=O.S,bus=O.bus;
const tr=(en,ru)=>O.tr(en,ru);
const textOf=p=>String(p.text||p.reasoning||p.thinking||'').replace(/\n{3,}/g,'\n\n').trim();
const running=p=>p.type==='reasoning'?!(p.time&&p.time.end):!!(p.state&&(p.state.status==='running'||p.state.status==='pending'));
const outputOf=p=>{const st=p.state||{},md=st.metadata||{};return O.stripAnsi(st.output!=null?st.output:(md.output||'')).replace(/\s+$/,'')};
const inputOf=p=>(p.state&&p.state.input)||{};
const exitOf=p=>{const md=(p.state&&p.state.metadata)||{};return md.exit!=null&&md.exit!==0?md.exit:null};
const failed=p=>p.type==='tool'&&(!!(p.state&&p.state.status==='error')||exitOf(p)!=null);
// [значок, идёт сейчас, уже сделано]
const VERBS={
  bash:['terminal','Выполняет команду','Команда'],
  read:['file','Читает файл','Прочитала файл'],
  edit:['edit','Меняет файл','Изменила файл'],
  multiedit:['edit','Меняет файл','Изменила файл'],
  write:['edit','Пишет файл','Записала файл'],
  patch:['edit','Меняет файл','Изменила файл'],
  apply_patch:['edit','Меняет файл','Изменила файл'],
  list:['folder','Открывает папку','Открыла папку'],
  glob:['search','Ищет файлы','Искала файлы'],
  grep:['search','Ищет в коде','Искала в коде'],
  websearch:['globe','Ищет в сети','Искала в сети'],
  codesearch:['globe','Ищет примеры','Искала примеры'],
  webfetch:['globe','Открывает страницу','Открыла страницу'],
  task:['bot','Работает помощник','Помощник'],
  skill:['bulb','Берёт навык','Навык']};
const HIDDEN=/^(todowrite|todoread|question)$/;
function subject(p){
  const i=inputOf(p),r=O.rel||(x=>x),path=i.filePath||i.path||i.file;
  if(/^(grep|glob)$/.test(p.tool))return String(i.pattern||'');
  if(path)return r(path);
  return String(i.query||i.url||i.name||i.pattern||i.description||(p.state&&p.state.title)||'');
}
// live — шаг правда идёт: после остановки ответа части без конца не должны вечно «думать»
function label(p,live){
  if(p.type==='reasoning')return live?tr('Thinking','Думает'):tr('Thoughts','Мысли');
  const v=VERBS[p.tool]||['code',p.tool,p.tool];return live?v[1]:v[2];
}
const iconOf=p=>p.type==='reasoning'?'bulb':(VERBS[p.tool]||['code'])[0];

// Раскрытая часть: перерисовываем только когда данные изменились, прокрутку вывода не сбиваем.
function fillBody(box,p){
  const sig=p.type==='reasoning'?String(textOf(p).length):[p.state&&p.state.status,outputOf(p).length,JSON.stringify(inputOf(p)).length].join('|');
  if(box._sig===sig)return;box._sig=sig;
  const sel='.term-out,.code-pre,.stp-md',old=box.querySelector(sel),stick=old&&old.scrollHeight-old.scrollTop-old.clientHeight<24,top=old?old.scrollTop:0;
  box.textContent='';
  if(p.type==='reasoning'){
    const md=h('div',{class:'stp-md p-text'});O.mdInto(md,textOf(p)||tr('No text yet','Пока без текста'));box.append(md);
  }else{
    const what=p.tool==='bash'?'':subject(p);
    if(what)box.append(h('div',{class:'al-path'},what));
    box.append(O.toolBody(p));
  }
  const neu=box.querySelector(sel);
  if(neu)neu.scrollTop=old?(stick?neu.scrollHeight:top):(running(p)?neu.scrollHeight:0);
}

// Круглое окно с Лири: живой клип поверх портрета. Работает — печатает, свободна — отдыхает.
function face(){
  const poster=(window.OCM_LIRY_ASSETS&&window.OCM_LIRY_ASSETS.poster)||'';
  const v=h('video',{class:'al-clip',playsinline:'',preload:'auto'});v.muted=true;v.loop=true;
  v.addEventListener('playing',()=>v.classList.add('on'));
  const node=h('div',{class:'al-face','aria-hidden':'true'},h('img',{src:poster,alt:'',draggable:false}),v);
  let want='';
  const play=()=>{const p=v.play();if(p&&p.catch)p.catch(()=>{})};
  return{node,set(busy){
    if(!O.liryClipUrl||S.opts.anim===false)return;
    const path='liry/app-'+(busy?'working':'idle')+'.mp4';
    if(path===want){if(v.paused&&v.src)play();return}
    want=path;v.classList.remove('on');
    O.liryClipUrl(path).then(url=>{if(want!==path)return;v.src=url;play()});
  }};
}

let sheet=null;
// шаги последнего ответа
function items(){
  const list=S.sid?O.visibleMsgs(S.sid):[],out=[];
  let a=list.length-1;while(a>=0&&list[a].info.role!=='assistant')a--;
  if(a<0)return out;
  let from=a;while(from>0&&list[from-1].info.role==='assistant')from--;
  list.slice(from,a+1).forEach(m=>m.parts.forEach(p=>{
    if(p.type==='reasoning'){if(textOf(p)||running(p))out.push(p)}
    else if(p.type==='tool'&&!HIDDEN.test(p.tool||''))out.push(p);
  }));
  return out;
}
function close(){
  if(!sheet)return;const s=sheet;sheet=null;clearInterval(s.timer);
  s.wrap.classList.add('out');setTimeout(()=>s.wrap.remove(),320);
}
// Список шагов: в телефонной шторке и в правой колонке на компьютере он один и тот же.
function panel(body,onLeave,onBusy){
  const list=h('div'),empty=h('div',{class:'al-empty'});
  const again=h('div',{class:'al-retry',hidden:true});
  const stop=h('button',{class:'lc-btn al-stop',onclick:()=>{O.api('POST','/session/'+S.sid+'/abort',{}).catch(e=>O.toast(e.message));onLeave()}},tr('Stop','Остановить'));
  body.append(again,list,empty);
  const rows=new Map(),openRows=new Set();

  function row(p){
    let r=rows.get(p.id);if(r)return r;
    const ic=h('span',{class:'al-ic'}),name=h('span',{class:'al-name'}),side=h('span',{class:'al-side'}),det=h('div',{class:'stp-body'});
    const head=h('button',{class:'al-head'},ic,name,side,h('span',{class:'al-chev'},O.icon('chevR')));
    const node=h('div',{class:'al-step'},head,det);
    head.onclick=()=>{openRows.has(p.id)?openRows.delete(p.id):openRows.add(p.id);render()};
    r={node,ic,name,side,det,head};rows.set(p.id,r);return r;
  }
  function render(){
    const all=items(),busy=!!(S.status[S.sid]&&S.status[S.sid].type!=='idle');
    const atEnd=body.scrollHeight-body.scrollTop-body.clientHeight<36;
    const keep=new Set(all.map(p=>p.id));
    for(const[id,r]of rows)if(!keep.has(id)){r.node.remove();rows.delete(id)}
    all.forEach((p,k)=>{
      const r=row(p),run=busy&&running(p),isOpen=openRows.has(p.id),icon=iconOf(p),state=run?'run':failed(p)?'bad':'';
      if(list.children[k]!==r.node)list.insertBefore(r.node,list.children[k]||null);
      if(r.ic._n!==icon){r.ic._n=icon;r.ic.textContent='';r.ic.append(O.icon(icon))}
      const title=label(p,run);if(r.name.textContent!==title)r.name.textContent=title;
      if(r.side._s!==state){r.side._s=state;r.side.textContent='';
        if(run)r.side.append(h('span',{class:'spin'}));else if(state)r.side.append(h('span',{class:'stp-err'},tr('error','ошибка')))}
      r.node.classList.toggle('open',isOpen);r.head.setAttribute('aria-expanded',String(isOpen));r.det.hidden=!isOpen;
      if(isOpen)fillBody(r.det,p);else{r.det.textContent='';r.det._sig=null}
    });
    const st=S.status[S.sid],retry=!!st&&st.type==='retry',key=retry?st.attempt+'|'+(st.message||''):'';
    again.hidden=!retry;
    if(retry&&again._k!==key){again._k=key;again.textContent='';
      const why=O.humanError(st.message);
      again.append(h('b',null,why.title),h('span',null,why.detail),h('small',null,tr('Attempt ','Попытка ')+st.attempt),
        h('button',{class:'lc-btn',onclick:async()=>{try{await O.api('POST','/session/'+S.sid+'/abort',{})}catch(e){}onLeave();O.openModels()}},tr('Another model','Другая модель')))}
    empty.hidden=!!all.length||retry;
    const none=busy?tr('Waiting for the first step…','Жду первый шаг…'):tr('Nothing yet','Пока ничего');
    if(empty.textContent!==none)empty.textContent=none;
    stop.hidden=!busy;
    onBusy(busy);
    if(atEnd&&busy&&!openRows.size)body.scrollTop=body.scrollHeight;
  }
  return{render,stop};
}
O.stepsPanel=panel;
function open(){
  if(sheet){close();return}
  const body=h('div',{class:'lc-dbody'});
  const liry=face();
  const p=panel(body,close,busy=>liry.set(busy));
  const x=h('button',{class:'lc-dx','aria-label':tr('Close','Закрыть'),onclick:close},O.icon('x'));
  const box=h('div',{class:'lc-sheet lc-drop al',role:'dialog'},
    h('div',{class:'lc-grab'}),
    h('div',{class:'al-top'},h('b',null,tr('What Liry is doing','Что делает Лири')),x),
    body,p.stop);
  const wrap=h('div',{class:'lc-drop-root'},h('div',{class:'lc-scrim',onclick:close}),box);
  box.querySelector('.al-top').prepend(liry.node);
  sheet={wrap,render:p.render,timer:0};
  document.body.appendChild(wrap);
  p.render();
  sheet.timer=setInterval(p.render,1000);
  if(O.playSfx)O.playSfx('open');
}
O.liryOpenDetails=open;
O.closeDetails=close;

let queued=0;
['msg','part','status','open'].forEach(n=>bus.on(n,()=>{if(!sheet||queued)return;queued=setTimeout(()=>{queued=0;if(sheet)sheet.render()},150)}));
const baseBack=O.back;
O.back=()=>{if(sheet){close();return true}return baseBack?baseBack():false};
})();
