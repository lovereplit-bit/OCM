// Мысли и команды агента: подробный журнал «Что делает Лири». В самой ленте чата их нет.
(function(){
const O=window.OCM,h=O.h,S=O.S,bus=O.bus;
const tr=(en,ru)=>O.tr(en,ru);
const textOf=p=>String(p.text||p.reasoning||p.thinking||'').replace(/\n{3,}/g,'\n\n').trim();
const running=p=>p.type==='reasoning'?!(p.time&&p.time.end):!!(p.state&&(p.state.status==='running'||p.state.status==='pending'));
const outputOf=p=>{const st=p.state||{},md=st.metadata||{};return O.stripAnsi(st.output!=null?st.output:(md.output||'')).replace(/\s+$/,'')};
const inputOf=p=>(p.state&&p.state.input)||{};
const exitOf=p=>{const md=(p.state&&p.state.metadata)||{};return md.exit!=null&&md.exit!==0?md.exit:null};
const failed=p=>p.type==='tool'&&(!!(p.state&&p.state.status==='error')||exitOf(p)!=null);
function seconds(p){const t=p.type==='reasoning'?p.time:(p.state&&p.state.time);if(!t||!t.start)return 0;return Math.max(0,((t.end||Date.now())-t.start)/1000)}
const fmtSec=s=>s<1?'':s<60?Math.round(s)+' с':Math.floor(s/60)+' мин '+Math.round(s%60)+' с';
const plural=(n,a,b,c)=>{const m=n%10,k=n%100;return n+' '+(m===1&&k!==11?a:m>=2&&m<=4&&(k<12||k>14)?b:c)};

// [значок, вид, идёт сейчас, уже сделано]
const VERBS={
  bash:['terminal','cmd','Выполняет','Выполнила'],
  read:['file','file','Читает','Прочитала'],
  edit:['edit','file','Меняет','Изменила'],
  multiedit:['edit','file','Меняет','Изменила'],
  write:['edit','file','Пишет файл','Записала'],
  patch:['edit','file','Правит','Применила патч'],
  apply_patch:['edit','file','Правит','Применила патч'],
  list:['folder','file','Открывает папку','Открыла папку'],
  glob:['search','file','Ищет файлы','Искала файлы'],
  grep:['search','file','Ищет в коде','Искала в коде'],
  websearch:['globe','web','Ищет в сети','Искала в сети'],
  codesearch:['globe','web','Ищет примеры','Искала примеры'],
  webfetch:['globe','web','Открывает страницу','Открыла страницу'],
  task:['bot','other','Помощник работает','Помощник закончил'],
  skill:['bulb','other','Берёт навык','Взяла навык']};
const HIDDEN=/^(todowrite|todoread|question)$/;
function subject(p){
  const i=inputOf(p),r=O.rel||(x=>x);
  if(p.tool==='bash')return String(i.command||'');
  const path=i.filePath||i.path||i.file;
  if(/^(grep|glob)$/.test(p.tool))return String(i.pattern||'');
  if(path)return r(path);
  if(p.tool==='task')return String(i.description||i.subagent_type||'');
  return String(i.query||i.url||i.name||i.pattern||i.description||(p.state&&p.state.title)||'');
}
function meta(p){
  const v=VERBS[p.tool]||['code','other',p.tool,p.tool];
  return{icon:v[0],kind:v[1],verb:running(p)?v[2]:v[3],subject:subject(p)};
}
function diffOf(p){
  if(p.type!=='tool'||!/^(edit|multiedit|write|patch|apply_patch)$/.test(p.tool)||failed(p))return null;
  const md=(p.state&&p.state.metadata)||{},i=inputOf(p);let a=0,d=0;
  if(md.filediff&&md.filediff.additions!=null){a=md.filediff.additions;d=md.filediff.deletions||0}
  else if(typeof md.diff==='string'&&md.diff)md.diff.split('\n').forEach(l=>{if(l[0]==='+'&&!l.startsWith('+++'))a++;else if(l[0]==='-'&&!l.startsWith('---'))d++});
  else if(i.oldString!=null)O.diffOps(String(i.oldString),String(i.newString||'')).forEach(o=>{if(o[0]==='+')a++;else if(o[0]==='-')d++});
  else if(i.content!=null)a=String(i.content).split('\n').length;
  return a||d?{a,d}:null;
}
const diffChips=d=>d?[h('span',{class:'diff-stat-val add'},'+'+d.a),h('span',{class:'diff-stat-val del'},'\u2212'+d.d)]:[];
const setText=(n,t)=>{if(n.textContent!==t)n.textContent=t};

// Раскрытая часть: перерисовываем только когда данные изменились, прокрутку вывода не сбиваем.
function fillBody(box,p){
  const sig=p.type==='reasoning'?textOf(p).length+'|'+running(p):[p.state&&p.state.status,outputOf(p).length,JSON.stringify(inputOf(p)).length].join('|');
  if(box._sig===sig)return;box._sig=sig;
  const old=box.querySelector('.term-out,.code-pre,.stp-md'),stick=old&&old.scrollHeight-old.scrollTop-old.clientHeight<24,top=old?old.scrollTop:0;
  box.textContent='';
  if(p.type==='reasoning'){
    const md=h('div',{class:'stp-md p-text'});O.mdInto(md,textOf(p)||tr('No text yet','Пока без текста'));box.append(md,copyBtn(()=>textOf(p)));
  }else{
    box.append(O.toolBody(p));
    if(p.tool!=='bash')box.append(copyBtn(()=>logOf(p)));
  }
  const neu=box.querySelector('.term-out,.code-pre,.stp-md');
  if(neu)neu.scrollTop=old?(stick?neu.scrollHeight:top):(running(p)?neu.scrollHeight:0);
}
const copyBtn=get=>h('button',{class:'stp-copy',onclick:e=>{e.stopPropagation();O.native.copy(get());O.toast(tr('Copied','Скопировано'),1200)}},O.icon('copy'),h('span',null,tr('Copy','Копировать')));

// ---------- журнал «Что делает Лири» ----------
const FILTERS=[['all','Всё'],['cmd','Команды'],['file','Файлы'],['think','Мысли']];
let sheet=null,filter='all',whole=false;
const itemKind=p=>p.type==='reasoning'?'think':meta(p).kind;
function turnMsgs(){
  const list=S.sid?O.visibleMsgs(S.sid):[];
  if(whole)return list.filter(m=>m.info.role==='assistant');
  let a=list.length;while(a>0&&list[a-1].info.role==='assistant')a--;
  if(a===list.length){let b=list.length-1;while(b>=0&&list[b].info.role!=='assistant')b--;a=b;while(a>0&&list[a-1].info.role==='assistant')a--;return b<0?[]:list.slice(a,b+1)}
  return list.slice(a);
}
function items(msgs){
  const out=[];
  msgs.forEach(m=>m.parts.forEach(p=>{
    if(p.type==='reasoning'){if(textOf(p)||running(p))out.push(p)}
    else if(p.type==='tool'&&!HIDDEN.test(p.tool||''))out.push(p);
  }));
  return out;
}
function logOf(p){
  if(p.type==='reasoning')return tr('Thoughts','Мысли')+':\n'+textOf(p);
  const m=meta(p),d=diffOf(p),out=outputOf(p),err=p.state&&p.state.error;
  if(p.tool==='bash')return'$ '+m.subject+(out?'\n'+out:'')+(exitOf(p)!=null?'\n[код '+exitOf(p)+']':'');
  return m.verb+': '+m.subject+(d?' (+'+d.a+' −'+d.d+')':'')+(err?'\n'+err:'');
}
function nowLabel(list,busy){
  if(!busy)return list.length?tr('Done','Готово'):tr('Idle','Свободна');
  const last=list[list.length-1];
  const run=[...list].reverse().find(p=>p.type==='tool'&&running(p));
  if(run)return meta(run).verb;
  if(last&&last.type==='reasoning'&&running(last))return tr('Thinking','Думает');
  return tr('Working','Работает');
}
function close(){
  if(!sheet)return;const s=sheet;sheet=null;clearInterval(s.timer);
  s.wrap.classList.add('out');setTimeout(()=>s.wrap.remove(),320);
}
function open(){
  if(sheet){close();return}
  const assets=window.OCM_LIRY_ASSETS||{};
  const now=h('div',{class:'lc-dnow'}),stats=h('div',{class:'al-stats'}),tabs=h('div',{class:'al-tabs',role:'tablist'});
  const body=h('div',{class:'lc-dbody'}),list=h('div',{class:'lc-tl'}),plan=h('div',{class:'al-plan'}),empty=h('div',{class:'al-empty'});
  body.append(list,plan,empty);
  const scope=h('button',{class:'al-scope',onclick:()=>{whole=!whole;render()}});
  FILTERS.forEach(([k,label])=>tabs.append(h('button',{'data-k':k,role:'tab',onclick:()=>{filter=k;render()}},label)));
  const copy=h('button',{class:'lc-btn s',onclick:()=>{const t=items(turnMsgs()).filter(p=>filter==='all'||itemKind(p)===filter).map(logOf).join('\n\n');
    if(!t){O.toast(tr('Nothing to copy','Копировать нечего'),1400);return}O.native.copy(t);O.toast(tr('Log copied','Журнал скопирован'),1400)}},tr('Copy log','Копировать журнал'));
  const main=h('button',{class:'lc-btn',onclick:()=>{if(sheet&&sheet.busy)O.api('POST','/session/'+S.sid+'/abort',{}).catch(e=>O.toast(e.message));close()}});
  const x=h('button',{class:'lc-dx','aria-label':'Закрыть',onclick:close},O.icon('x'));
  const box=h('div',{class:'lc-sheet lc-drop al',role:'dialog'},
    h('div',{class:'lc-grab'}),
    h('div',{class:'lc-dhead'},h('img',{class:'lc-dava',src:assets.poster||'',alt:''}),
      h('div',{class:'lc-dht'},h('div',{class:'lc-dcap'},tr('What Liry is doing','Что делает Лири')),now),x),
    stats,h('div',{class:'al-bar'},tabs,scope),body,h('div',{class:'lc-dfoot'},copy,main));
  const wrap=h('div',{class:'lc-drop-root'},h('div',{class:'lc-scrim',onclick:close}),box);
  const rows=new Map(),openRows=new Set();

  function row(p){
    let r=rows.get(p.id);if(r)return r;
    const nd=h('span',{class:'lc-nd al-nd'}),tt=h('div',{class:'lc-sttl'}),sb=h('div',{class:'lc-ssub'}),side=h('span',{class:'al-side'}),det=h('div',{class:'stp-body'});
    const head=h('button',{class:'al-head'},h('span',{class:'al-txt'},tt,sb),side);
    const node=h('div',{class:'lc-step al-step'},nd,head,det);
    head.onclick=()=>{openRows.has(p.id)?openRows.delete(p.id):openRows.add(p.id);render()};
    r={node,nd,tt,sb,side,det,head};rows.set(p.id,r);return r;
  }
  function render(){
    const msgs=turnMsgs(),all=items(msgs),busy=!!(S.status[S.sid]&&S.status[S.sid].type!=='idle');
    const atEnd=body.scrollHeight-body.scrollTop-body.clientHeight<36;
    sheet.busy=busy;
    setText(now,nowLabel(all,busy));now.classList.toggle('shim',busy);
    // сводка
    const cmds=all.filter(p=>p.tool==='bash').length,bad=all.filter(failed).length,files=new Set();let a=0,d=0,tok=0,from=0,to=0;
    all.forEach(p=>{const df=diffOf(p);if(df){a+=df.a;d+=df.d;files.add(subject(p))}});
    msgs.forEach(m=>{const i=m.info,t=i.tokens;if(t)tok+=(t.input||0)+(t.output||0);
      if(i.time&&i.time.created){if(!from||i.time.created<from)from=i.time.created;to=Math.max(to,i.time.completed||(busy?Date.now():i.time.created))}});
    const chips=[];
    if(cmds)chips.push(h('span',null,plural(cmds,'команда','команды','команд')));
    if(files.size)chips.push(h('span',null,plural(files.size,'файл','файла','файлов')+' ',...diffChips({a,d})));
    if(bad)chips.push(h('span',{class:'stp-err'},plural(bad,'ошибка','ошибки','ошибок')));
    if(to-from>=1000)chips.push(h('span',null,fmtSec((to-from)/1000)));
    if(tok)chips.push(h('span',null,O.fmtK(tok)+' ток.'));
    stats.textContent='';stats.append(...chips);stats.hidden=!chips.length;
    tabs.querySelectorAll('button').forEach(b=>{const on=b.dataset.k===filter;b.classList.toggle('on',on);b.setAttribute('aria-selected',String(on))});
    setText(scope,whole?tr('Whole chat','Весь диалог'):tr('This reply','Этот ответ'));
    // шаги
    const shown=all.filter(p=>filter==='all'||itemKind(p)===filter),keep=new Set(shown.map(p=>p.id));
    for(const[id,r]of rows)if(!keep.has(id)){r.node.remove();rows.delete(id)}
    shown.forEach((p,k)=>{
      const r=row(p),think=p.type==='reasoning',m=think?null:meta(p),run=busy&&running(p),isOpen=openRows.has(p.id);
      if(list.children[k]!==r.node)list.insertBefore(r.node,list.children[k]||null);
      const icon=think?'bulb':m.icon,key=icon+run+failed(p);
      if(r.nd._k!==key){r.nd._k=key;r.nd.textContent='';r.nd.className='lc-nd al-nd'+(run?' run':'')+(failed(p)?' bad':'');r.nd.append(O.icon(icon))}
      setText(r.tt,think?(run?tr('Thinking','Думает'):tr('Thoughts','Мысли')):(p.tool==='bash'?(inputOf(p).description||m.verb):m.verb));
      setText(r.sb,think?textOf(p).replace(/[*_#`>]/g,'').slice(0,220):(p.tool==='bash'?'$ '+m.subject:m.subject));
      r.sb.classList.toggle('mono',!think);r.sb.hidden=isOpen&&(think||p.tool==='bash');
      r.side.textContent='';if(m)r.side.append(...diffChips(diffOf(p)));
      const sec=fmtSec(seconds(p));
      if(exitOf(p)!=null)r.side.append(h('span',{class:'stp-err'},tr('exit ','код ')+exitOf(p)));
      else if(failed(p))r.side.append(h('span',{class:'stp-err'},tr('error','ошибка')));
      if(run)r.side.append(h('span',{class:'spin'}));else if(sec)r.side.append(h('span',null,sec));
      r.head.setAttribute('aria-expanded',String(isOpen));r.det.hidden=!isOpen;
      if(isOpen)fillBody(r.det,p);else{r.det.textContent='';r.det._sig=null}
    });
    // план: что ещё впереди
    const todos=filter==='all'?(S.todos[S.sid]||[]).filter(t=>t.status!=='completed'&&t.status!=='cancelled'):[];
    plan.textContent='';
    if(todos.length){plan.append(h('b',null,tr('Next','Дальше по плану')));todos.forEach(t=>plan.append(h('div',{class:t.status==='in_progress'?'now':''},t.content||t.title||'')))}
    empty.hidden=!!(shown.length||todos.length);
    setText(empty,all.length?tr('Nothing in this filter','Здесь пока пусто'):busy?tr('Waiting for the first step…','Жду первый шаг…'):tr('Liry has not done anything yet','Лири пока ничего не делала'));
    setText(main,busy?tr('Stop','Остановить'):tr('Close','Закрыть'));
    if(atEnd&&busy)body.scrollTop=body.scrollHeight;
  }
  sheet={wrap,render,timer:0,busy:false};
  document.body.appendChild(wrap);
  render();body.scrollTop=body.scrollHeight;
  sheet.timer=setInterval(render,1000);
  if(O.playSfx)O.playSfx('open');
}
O.liryOpenDetails=open;
O.closeDetails=close;

let queued=0;
['msg','part','status','todo','open'].forEach(n=>bus.on(n,()=>{if(!sheet||queued)return;queued=setTimeout(()=>{queued=0;if(sheet)sheet.render()},150)}));
const baseBack=O.back;
O.back=()=>{if(sheet){close();return true}return baseBack?baseBack():false};
})();
