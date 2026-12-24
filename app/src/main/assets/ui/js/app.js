(function(){
const O=window.OCM,h=O.h,S=O.S,api=O.api,bus=O.bus;
let built=false,tab='chat',sideTab='term',T={},P={},B={},SP={},SB={};
const wide=()=>innerWidth>=820;

O.tr=(en,ru)=>(O.store.get('lang','ru')==='en'?en:ru);

// Стеклянная навигация: 5 вкладок как в эталоне — Чат, Лента, Файлы, Терминал, Меню.
const NAV=[
  ['chat','chat',()=>O.tr('Chat','Чат')],
  ['news','news',()=>O.tr('Feed','Лента')],
  ['files','folder',()=>O.tr('Files','Файлы')],
  ['term','terminal',()=>O.tr('Terminal','Терминал')],
  ['changes','branch',()=>O.tr('Changes','Изменения')]
];

function build(){
  if(built)return;built=true;
  const app=O.$('#app');

  // Шапка: стеклянные капсулы — меню слева, Лира по центру (liry.js), голос+ещё справа.
  T.menu=h('button',{class:'top-menu-btn','aria-label':O.tr('Menu','Меню'),onclick:()=>O.openSessions()},O.icon('menu'));
  const topLeft=h('div',{class:'top-left-box'},T.menu);
  // скрытый слот для совместимости: liry.js ищет .top-status-btn
  T.status=h('span',{class:'top-status-btn',style:{display:'none'},'aria-hidden':'true'});
  T.voice=h('button',{class:'pill-ibtn','aria-label':O.tr('Voice mode','Голосовой режим'),title:O.tr('Voice mode','Голосовой режим'),onclick:()=>O.openVoiceChat&&O.openVoiceChat()},O.icon('wave'));
  T.more=h('button',{class:'pill-ibtn','aria-label':O.tr('More','Ещё'),title:O.tr('More','Ещё'),onclick:openMore},O.icon('dots'));
  const topRight=h('div',{class:'top-right-pill'},T.voice,h('span',{class:'pill-sep'}),T.more);
  const top=h('div',{id:'top',class:'liry-top'},topLeft,h('div',{class:'liry-slot','aria-hidden':'true'}),topRight);

  T.banner=h('div',{id:'banner',class:'hide'});

  // Панели: файлы, чат, лента новостей, боковая (терминал/изменения).
  P.files=h('div',{id:'pane-files',class:'pane'});
  P.chat=h('div',{id:'pane-chat',class:'pane'});
  P.news=h('div',{id:'pane-news',class:'pane'});
  P.side=h('div',{id:'pane-side',class:'pane'});

  SP.term=h('div',{class:'side-pane'});
  SP.changes=h('div',{class:'side-pane'});
  SB.term=h('button',{onclick:()=>O.setTab('term')},O.tr('Terminal','Терминал'));
  SB.changes=h('button',{onclick:()=>O.setTab('changes')},O.tr('Changes','Изменения'));
  P.side.append(h('div',{id:'side-tabs'},SB.term,SB.changes),SP.term,SP.changes);

  const main=h('div',{id:'main'},P.files,P.chat,P.news,P.side);

  // Нижняя стеклянная панель-навигация: активная вкладка — чистый тёмный круг (без WebGL-капли, она давала артефакт-«полумесяц»).
  B.tabs={};
  const glassTabs=h('div',{class:'glass-tabs'});
  O.mountTabs(glassTabs);
  NAV.forEach(([id,ic,label])=>{
    const b=h('button',{class:'glass-tab','aria-label':label(),title:label(),onclick:()=>openTab(id)},
      O.tabIcon(id),h('span',{class:'tab-dot'}),h('span',{class:'tab-badge'}));
    B.tabs[id]=b;glassTabs.append(b);
  });
  const bottomBar=h('div',{id:'bottom-bar'},glassTabs);

  // Живой фон: серая матовая масса в правом нижнем углу, видна только пока агент работает (html[data-busy=1])
  const aur=h('div',{class:'aur','aria-hidden':'true'},h('i'),h('i'),h('i')),mat=h('div',{class:'mat','aria-hidden':'true'});
  app.append(aur,mat,top,T.banner,main,bottomBar);

  O.filesInit(P.files);
  O.chatInit(P.chat);
  O.newsInit(P.news);
  O.termInit(SP.term);
  O.changesInit(SP.changes);

  addEventListener('resize',O.debounce(layout,100));
  ['open','session','sessions','status','msg','vcs','dir','meta','diff'].forEach(e=>bus.on(e,O.debounce(updateTop,120)));
  bus.on('conn',updateBanner);
  bus.on('statuspanel',refreshStatus);
  layout();
  updateTop();
}

function openTab(id){
  if(id==='menu'){O.playSfx('tab');O.openSessions();return}
  if(O.getTab()===id)return;
  O.playSfx('tab');
  O.setTab(id);
}

function openMore(){
  O.playSfx('tab');
  const items=[];
  items.push({icon:'server',label:O.tr('Server & MCP status','Статус сервера и MCP'),sub:O.tr('Core, providers, MCP servers','Ядро, провайдеры, MCP-серверы'),fn:()=>O.openStatus()});
  items.push({icon:'folder',label:O.tr('Projects','Проекты'),sub:O.tr('New project, agent studio','Новый проект, студия агентов'),fn:()=>O.openProjects()});
  items.push({icon:'cpu',label:O.tr('Session tokens','Токены сессии'),sub:O.tr('Context usage of this chat','Заполненность контекста чата'),fn:()=>O.openTokensModal()});
  if(O.openConnectors)items.push({icon:'plug',label:O.tr('Connectors','Коннекторы'),sub:O.tr('GitHub, Magnific, Meshy and more','GitHub, Magnific, Meshy и другие сервисы'),fn:()=>O.openConnectors()});
  if(O.openThemes)items.push({icon:'palette',label:O.tr('Appearance','Оформление'),sub:O.tr('Theme and accent','Тема и акцент'),fn:()=>O.openThemes()});
  items.push({icon:'branch',label:O.tr('Changes','Изменения'),sub:O.tr('Session diff and git status','Диффы сессии и статус git'),fn:()=>O.setTab('changes')});
  items.push({icon:'sliders',label:O.tr('Settings','Настройки'),fn:()=>O.openSettings()});
  O.actions(O.tr('More','Ещё'),items);
}

function syncTabs(){
  if(!B.tabs)return;
  NAV.forEach(([id])=>{
    const on=(id===tab);
    const was=B.tabs[id].classList.contains('active');
    B.tabs[id].classList.toggle('active',on);
    if(was&&!on){const b=B.tabs[id];b.classList.add('leaving');setTimeout(()=>b.classList.remove('leaving'),420)}
  });
}

function layout(){
  const app=O.$('#app');
  const w=wide();
  app.dataset.mode=w?'wide':'narrow';
  P.files.classList.toggle('show',!w&&tab==='files');
  P.chat.classList.toggle('show',!w&&tab==='chat');
  P.news.classList.toggle('show',!w&&tab==='news');
  P.side.classList.toggle('show',!w&&(tab==='term'||tab==='changes'));
  SP.term.classList.toggle('show',sideTab==='term');
  SP.changes.classList.toggle('show',sideTab==='changes');
  SB.term.classList.toggle('on',sideTab==='term');
  SB.changes.classList.toggle('on',sideTab==='changes');
  if(B.tabs)B.tabs.chat.classList.toggle('active',tab==='chat');
  syncTabs();
  if(O.moveLens)O.moveLens();
  if(O.termShown)O.termShown();
}

O.getTab=()=>tab;
O.setTab=t=>{
  if(t!=='news'&&t!=='chat'&&t!=='files'&&t!=='term'&&t!=='changes')return;
  tab=t;
  if(t==='term'||t==='changes')sideTab=t;
  layout();
  if(t==='chat'&&S.sid&&O.markSessionRead)O.markSessionRead(S.sid);
  if(t==='files')O.refreshFiles(false);
  if(t==='changes')O.refreshChanges();
  if(t==='news'&&O.refreshNews)O.refreshNews();
};

O.calcSessionTokens=sid=>{
  const msgs=O.visibleMsgs(sid||S.sid);
  let input=0,output=0,reasoning=0,total=0;
  for(const m of msgs){
    const info=m.info;
    if(info&&info.tokens){
      input+=(info.tokens.input||0);
      output+=(info.tokens.output||0);
      reasoning+=(info.tokens.reasoning||0);
    }
  }
  total=input+output+reasoning;
  const usage=O.contextUsage(sid||S.sid);
  return{input,output,reasoning,total,pct:usage?usage.pct:null,lim:usage?usage.lim:null};
};

O.openTokensModal=()=>{
  const tok=O.calcSessionTokens(S.sid);
  const card=h('div',{class:'settings-card'},
    h('div',{class:'settings-row'},
      h('div',{class:'settings-row-icon'},O.icon('cpu')),
      h('div',{class:'settings-row-text'},
        h('b',null,O.tr('Total Tokens in Session','Всего токенов в сессии')),
        h('span',null,tok.total.toLocaleString()+' ('+O.fmtK(tok.total)+')'))),
    h('div',{class:'settings-row'},
      h('div',{class:'settings-row-icon blue'},O.icon('down')),
      h('div',{class:'settings-row-text'},
        h('b',null,O.tr('Prompt Tokens (Input)','Входящие токены (Промпт)')),
        h('span',null,tok.input.toLocaleString()))),
    h('div',{class:'settings-row'},
      h('div',{class:'settings-row-icon'},O.icon('up')),
      h('div',{class:'settings-row-text'},
        h('b',null,O.tr('Completion Tokens (Output)','Исходящие токены (Генерация)')),
        h('span',null,tok.output.toLocaleString()))),
    tok.reasoning?h('div',{class:'settings-row'},
      h('div',{class:'settings-row-icon'},O.icon('bulb')),
      h('div',{class:'settings-row-text'},
        h('b',null,O.tr('Reasoning Tokens','Токены размышлений')),
        h('span',null,tok.reasoning.toLocaleString()))):null,
    tok.pct!=null?h('div',{class:'settings-row'},
      h('div',{class:'settings-row-icon'},O.icon('memory')),
      h('div',{class:'settings-row-text'},
        h('b',null,O.tr('Context Window Utilization','Заполненность контекста')),
        h('span',null,tok.pct+'%'+(tok.lim?' / '+O.fmtK(tok.lim)+' tok':'')))):null
  );
  O.sheet(O.tr('Token Statistics','Статистика токенов'),card);
};

function updateTop(){
  if(!built)return;
  // Статус MCP: подсветка кнопки «ещё», если что-то требует внимания.
  const v=Object.values(S.mcp||{});
  const hasErr=v.some(x=>x.status==='failed'||x.status==='needs_auth');
  if(T.more)T.more.classList.toggle('active',hasErr);
  if(T.menu){
    const anyBusy=(S.sessions||[]).some(x=>O.isSessionBusy&&O.isSessionBusy(x.id));
    const anyUnread=(S.sessions||[]).some(x=>O.hasUnreadMessages&&O.hasUnreadMessages(x.id)>0);
    T.menu.classList.toggle('has-busy',anyBusy);
    T.menu.classList.toggle('has-unread',!anyBusy&&anyUnread);
  }
  // Бейдж на вкладке «Чат», когда в другой сессии есть непрочитанное.
  if(B.tabs&&B.tabs.chat){
    const unreadHere=S.sid?((O.hasUnreadMessages&&O.hasUnreadMessages(S.sid))>0):false;
    const badge=B.tabs.chat.querySelector('.tab-badge');
    if(badge)badge.classList.toggle('show',unreadHere);
  }
}

// если сервер долго не поднимается или упал с ошибкой, показываем это прямо в чате: журнал и перезапуск
let downT=null,stuck=false,bootErr='';
const restartCore=()=>{stuck=false;bootErr='';clearTimeout(downT);downT=null;updateBanner();try{OC.restartServer()}catch(e){}};
O.on('boot',d=>{bootErr=String(d.error||'');updateBanner()});
const serverDown=()=>!S.up&&!(O.native.state()||{}).ready;
function updateBanner(){
  if(!built)return;
  T.banner.textContent='';
  if(!serverDown()){stuck=false;bootErr='';clearTimeout(downT);downT=null}
  else if(!downT)downT=setTimeout(()=>{stuck=true;updateBanner()},25000);
  T.banner.classList.toggle('stuck',!!(stuck||bootErr)&&serverDown());
  if((stuck||bootErr)&&serverDown()){
    let tail='';try{tail=(bootErr||OC.readLog()||'').trim().split('\n').filter(Boolean).pop()||''}catch(e){}
    T.banner.append(h('b',null,O.tr('The local server does not start','Локальный сервер не запускается')),
      tail?h('small',{class:'mono'},tail.slice(0,160)):null,
      h('div',{class:'bn-acts'},
        h('button',{class:'btn sm',onclick:()=>O.openServerLog()},O.tr('Log','Журнал')),
        h('button',{class:'btn sm pri',onclick:restartCore},O.tr('Restart','Перезапустить'))));
    T.banner.classList.remove('hide');
  }else if(S.offline&&!S.up){
    T.banner.append(O.icon('wifiOff'),h('span',null,O.tr('No connection — showing cached chats','Нет соединения — показаны кэшированные чаты')));
    T.banner.classList.remove('hide');
  }else if(!S.up){
    T.banner.append(h('span',{class:'spin',style:{width:'12px',height:'12px'}}),h('span',null,O.tr('Connecting to local runtime...','Подключение к локальному серверу...')));
    T.banner.classList.remove('hide');
  }else{
    T.banner.classList.add('hide');
  }
}

async function refreshStatus(){
  try{
    const m=await api('GET','/mcp');
    S.mcp=m;
    updateTop();
  }catch{}
}

O.enter=async opt=>{
  if(window.OC?.ttsSelect)OC.ttsSelect(O.store.get("voice","irina"));
  // женский офлайн-голос грузим заранее, чтобы он был готов к первому голосовому ответу
  if(window.OC?.ttsPrepare&&O.store.get("voice","irina")==="irina"&&!O._ttsWarm){O._ttsWarm=1;setTimeout(()=>{try{OC.ttsPrepare()}catch(e){}},5000)}
  build();
  O.saveOpts();
  S.up=false;
  updateBanner();
  OC.sseStart();
  await O.setDir(O.store.get('dir','/root'));
  updateBanner();
  updateTop();
  refreshStatus();
  O.iconsReady.then(()=>{O.refreshFiles(false)});
  if(!O.store.get("desktopSeen"))O.desktopTeaser();
  O.refreshShared();
};

O.reconnect=async()=>{
  if(!built)return;
  S.offline=false;
  S.up=true;
  updateBanner();
  try{OC.sseStart()}catch(e){}
  await O.setDir(S.dir||O.store.get('dir','/root'));
  updateBanner();
  refreshStatus();
};

O.on('server',d=>{
  if(!built)return;
  S.up=!!d.ready;
  updateBanner();
  if(d.ready){
    try{OC.sseStart()}catch(e){}
    refreshStatus();
  }
});

const baseBack=O.back;
O.back=()=>{
  if(baseBack())return true;
  if(built&&!wide()&&tab!=='chat'){
    O.setTab('chat');
    return true;
  }
  return false;
};


// Мягкие двухнотные чимы (синус + тихая октава): рядом с микрофоном играем
// тихо. Родные звуки Google-распознавателя глушатся на нативной стороне.
O.playSfx=kind=>{
  try{
    const AC=window.AudioContext||window.webkitAudioContext;
    if(!AC)return;
    const ctx=O._sfxCtx||(O._sfxCtx=new AC());
    if(ctx.state==='suspended')ctx.resume().catch(()=>{});
    const now=ctx.currentTime+0.01;
    // [freq Hz, delay s, duration s, peak gain]
    const NOTES={
      'voice-open': [[659.25,0,0.30,0.042],[880.00,0.09,0.46,0.038]],   // E5 -> A5, rising
      'voice-close':[[659.25,0,0.26,0.036],[440.00,0.09,0.42,0.034]],   // E5 -> A4, falling
      'voice-start':[[587.33,0,0.22,0.038],[880.00,0.07,0.32,0.034]],   // D5 -> A5, short rising
      'voice-stop': [[587.33,0,0.20,0.034],[392.00,0.07,0.34,0.032]],   // D5 -> G4, short falling
      'send':       [[523.25,0,0.20,0.030],[783.99,0.06,0.32,0.027]],   // C5 -> G5
      'error':      [[392.00,0,0.28,0.036],[311.13,0.10,0.46,0.034]],   // G4 -> Eb4
      'tab':        [[1244.51,0,0.07,0.016]],                           // короткий тик D#6
      'post':       [[659.25,0,0.16,0.034],[880.00,0.07,0.20,0.030],[1318.51,0.14,0.34,0.028]], // E5-A5-E6: публикация
      'unlock':     [[880.00,0,0.14,0.032],[1108.73,0.09,0.18,0.030],[1318.51,0.18,0.42,0.030]] // A5-C#6-E6: админка
    };
    const notes=NOTES[kind];
    if(!notes)return;
    notes.forEach(([freq,delay,dur,vol])=>{
      const t0=now+delay,g=ctx.createGain();
      g.gain.setValueAtTime(0,t0);
      g.gain.linearRampToValueAtTime(vol,t0+0.022);                    // soft attack, no click
      g.gain.exponentialRampToValueAtTime(0.0001,t0+dur);              // smooth tail
      g.connect(ctx.destination);
      [[freq,1],[freq*2,0.16]].forEach(([f,mul])=>{                    // fundamental + light harmonic
        const o=ctx.createOscillator(),og=ctx.createGain();
        o.type='sine';o.frequency.setValueAtTime(f,t0);
        og.gain.setValueAtTime(mul,t0);
        o.connect(og);og.connect(g);
        o.start(t0);o.stop(t0+dur+0.05);
      });
    });
  }catch(_){}
};

O.playChime=kind=>{
  try{if(window.OC&&window.OC.testSound){window.OC.testSound(kind);return}}catch(e){}
  try{
    const ctx=new (window.AudioContext||window.webkitAudioContext)();
    if(!ctx)return;
    const now=ctx.currentTime;
    const notes=kind==='done'?[[659.25,0,0.11],[880,0.11,0.13],[1318.5,0.24,0.36]]
      :(kind==='action'?[[784,0,0.11],[1046.5,0.11,0.28]]
      :[[587.33,0,0.15],[493.88,0.15,0.32]]);
    notes.forEach(([freq,delay,dur])=>{
      const osc=ctx.createOscillator();
      const gain=ctx.createGain();
      osc.type='sine';
      osc.frequency.setValueAtTime(freq,now+delay);
      gain.gain.setValueAtTime(0.0001,now+delay);
      gain.gain.exponentialRampToValueAtTime(0.045,now+delay+0.04);
      gain.gain.exponentialRampToValueAtTime(0.0001,now+delay+dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now+delay);
      osc.stop(now+delay+dur+0.05);
    });
  }catch(e){}
};

addEventListener('unhandledrejection',e=>console.error(e.reason));
document.addEventListener('DOMContentLoaded',()=>{
  O.saveOpts();
  O.bootRun();
});
})();
