(function(){
const O=window.OCM,h=O.h,S=O.S,api=O.api,bus=O.bus;
let built=false,tab='chat',sideTab='term',T={},P={},B={},SP={},SB={};
const wide=()=>innerWidth>=820;

O.tr=(en,ru)=>(O.store.get('lang','ru')==='en'?en:ru);

function build(){
  if(built)return;built=true;
  const app=O.$('#app');

  // Minimal Top Header matching Screenshot 1: Hamburger on left, Tokens badge right next to it, Ghost mascot on right
  T.menu=h('button',{class:'top-menu-btn',onclick:()=>O.openSessions()},O.icon('menu'));
  const BOLT_SVG='<svg viewBox="0 0 24 24" width="13" height="13" fill="#71717a" style="display:inline-block;vertical-align:middle;margin-right:3px;"><path d="M13 2L3 14h7v8l11-13h-8l1-7z"/></svg>';
  T.tokensVal=h('span',{class:'top-tokens-val'},'0 tok');
  T.tokens=h('button',{class:'top-tokens-btn',style:{display:'none'},title:O.tr('Session Tokens / Context','Токены сессии / Контекст'),onclick:()=>O.openTokensModal()},h('span',{class:'tok-bolt',html:BOLT_SVG}),T.tokensVal);
  const topLeft=h('div',{class:'top-left-box'},T.menu,T.tokens);
  T.status=h('button',{class:'top-status-btn',title:O.tr('Server & MCP Status','Статус сервера и MCP'),onclick:()=>O.openStatus()},O.icon('sliders'));
  const top=h('div',{id:'top'},topLeft,T.status);

  T.banner=h('div',{id:'banner',class:'hide'});

  // Panes
  P.files=h('div',{id:'pane-files',class:'pane'});
  P.chat=h('div',{id:'pane-chat',class:'pane'});
  P.side=h('div',{id:'pane-side',class:'pane'});

  SP.term=h('div',{class:'side-pane'});
  SP.changes=h('div',{class:'side-pane'});
  SB.term=h('button',{onclick:()=>O.setTab('term')},O.tr('Terminal','Терминал'));
  SB.changes=h('button',{onclick:()=>O.setTab('changes')},O.tr('Changes','Изменения'));
  P.side.append(h('div',{id:'side-tabs'},SB.term,SB.changes),SP.term,SP.changes);

  const main=h('div',{id:'main'},P.files,P.chat,P.side);

  // Bottom Pill Bar matching Screenshot 1: Centered [Chat] and [Memory on]
  let memOn=O.store.get('memory',true);
  const memLabel=()=>memOn?(O.tr('Memory on','Память вкл')):(O.tr('Memory off','Память выкл'));
  B.chat=h('button',{class:'bottom-pill active',onclick:()=>O.setTab('chat')},O.icon('chat'),h('span',null,O.tr('Chat','Чат')));
  B.memTxt=h('span',null,memLabel());
  B.memory=h('button',{class:'bottom-pill'+(memOn?' active':''),onclick:()=>{
    memOn=!memOn;
    O.store.set('memory',memOn);
    B.memTxt.textContent=memLabel();
    B.memory.classList.toggle('active',memOn);
    O.toast(memOn?(O.tr('Memory active: persistent project rules enabled','Память активна: правила и контекст включены')):(O.tr('Memory disabled','Память отключена')),2000);
  }},O.icon('memory'),B.memTxt);

  const bottomBar=h('div',{id:'bottom-bar'},B.chat,B.memory);

  app.append(top,T.banner,main,bottomBar);

  O.filesInit(P.files);
  O.chatInit(P.chat);
  O.termInit(SP.term);
  O.changesInit(SP.changes);

  addEventListener('resize',O.debounce(layout,100));
  ['open','session','sessions','status','msg','vcs','dir','meta','diff'].forEach(e=>bus.on(e,O.debounce(updateTop,120)));
  bus.on('conn',updateBanner);
  bus.on('statuspanel',refreshStatus);
  layout();
  updateTop();
}

function layout(){
  const app=O.$('#app');
  const w=wide();
  app.dataset.mode=w?'wide':'narrow';
  P.files.classList.toggle('show',!w&&tab==='files');
  P.chat.classList.toggle('show',!w&&tab==='chat');
  P.side.classList.toggle('show',!w&&(tab==='term'||tab==='changes'));
  SP.term.classList.toggle('show',sideTab==='term');
  SP.changes.classList.toggle('show',sideTab==='changes');
  SB.term.classList.toggle('on',sideTab==='term');
  SB.changes.classList.toggle('on',sideTab==='changes');
  if(B.chat)B.chat.classList.toggle('active',tab==='chat');
  if(O.termShown)O.termShown();
}

O.getTab=()=>tab;
O.setTab=t=>{
  tab=t;
  if(t==='term'||t==='changes')sideTab=t;
  layout();
  if(t==='chat'&&S.sid&&O.markSessionRead)O.markSessionRead(S.sid);
  if(t==='files')O.refreshFiles(false);
  if(t==='changes')O.refreshChanges();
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
  if(T.tokensVal){
    const msgs=S.sid?O.visibleMsgs(S.sid):[];
    const hasStartedChat=!!(S.sid&&msgs.length>0);
    if(T.tokens)T.tokens.style.display=hasStartedChat?'inline-flex':'none';
    const tok=O.calcSessionTokens(S.sid);
    const txt=tok.total>0?(O.fmtK(tok.total)+' tok'):'0 tok';
    const pct=tok.pct!=null?(' · '+tok.pct+'%'):'';
    T.tokensVal.textContent=txt+pct;
  }
  // Status icon dot/indicator if MCP needs attention
  const v=Object.values(S.mcp||{});
  const hasErr=v.some(x=>x.status==='failed'||x.status==='needs_auth');
  if(T.status)T.status.classList.toggle('active',hasErr);
  if(T.menu){
    const anyBusy=(S.sessions||[]).some(x=>O.isSessionBusy&&O.isSessionBusy(x.id));
    const anyUnread=(S.sessions||[]).some(x=>O.hasUnreadMessages&&O.hasUnreadMessages(x.id)>0);
    T.menu.classList.toggle('has-busy',anyBusy);
    T.menu.classList.toggle('has-unread',!anyBusy&&anyUnread);
  }
}

function updateBanner(){
  if(!built)return;
  T.banner.textContent='';
  if(S.offline&&!S.up){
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
  build();
  O.saveOpts();
  S.up=false;
  updateBanner();
  OC.sseStart();
  if(O.checkAccount)O.checkAccount();
  await O.setDir(O.store.get('dir','/root'));
  updateBanner();
  updateTop();
  refreshStatus();
  O.iconsReady.then(()=>{O.refreshFiles(false)});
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


// Soft two-note chimes (sine + a quiet octave harmonic, slow attack, long
// exponential decay) instead of a single sliding beep. Quiet on purpose:
// these play next to the microphone, the native side mutes Google's own cue.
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
      'error':      [[392.00,0,0.28,0.036],[311.13,0.10,0.46,0.034]]    // G4 -> Eb4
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
      gain.gain.exponentialRampToValueAtTime(0.18,now+delay+0.015);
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
