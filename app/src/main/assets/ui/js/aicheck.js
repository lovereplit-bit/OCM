// Проверка ответа ИИ сразу после входа: тестовый запрос выбранной модели во временной скрытой сессии.
// Если она молчит — пробуем другие бесплатные и переключаемся на ответившую.
(()=>{
const O=window.OCM,h=O.h,S=O.S;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
O.hidden=new Set();                                   // служебные сессии: не видны в списке и не шумят

/* Понятная причина вместо «Service Unavailable» и «timeout». */
O.humanError=raw=>{
  const m=String((raw&&raw.message)||raw||'').replace(/^(service unavailable|too many requests|forbidden|unauthorized|payment required|not found|bad gateway|gateway timeout|internal server error)\s*:\s*/i,'').trim();
  const ru=/[а-яё]/i.test(m);
  const pick=(title,fallback)=>({title,detail:ru?m:fallback});
  if(/все ключи|overload|unavailable|не отвечает|\b50\d\b/i.test(m))return pick(O.tr('The provider is not answering','Провайдер не отвечает'),O.tr('Wait a little or choose another model','Подождите или выберите другую модель'));
  if(/quota|квот|usage.?limit|insufficient|credit|payment|\b402\b/i.test(m))return pick(O.tr('Quota used up','Квота исчерпана'),O.tr('Choose another model','Выберите другую модель'));
  if(/rate.?limit|too many|\b429\b|лимит/i.test(m))return pick(O.tr('Too many requests','Лимит запросов'),O.tr('Wait a little or choose another model','Подождите или выберите другую модель'));
  if(/api.?key|unauthori|forbidden|\b40[13]\b|ключ/i.test(m))return pick(O.tr('The key was rejected','Ключ не принят'),O.tr('Choose another model','Выберите другую модель'));
  if(/timeout|timed out|не ответил|network|econn|socket|unable to connect|fetch failed/i.test(m))return pick(O.tr('No connection to the model','Нет связи с моделью'),O.tr('Check the internet connection','Проверьте интернет'));
  return{title:O.tr('The model is not answering','Модель не отвечает'),detail:m.slice(0,140)||O.tr('Choose another model','Выберите другую модель')};
};

const OFF={'*':false,bash:false,edit:false,write:false,read:false,grep:false,glob:false,list:false,task:false,webfetch:false,websearch:false,todowrite:false,todoread:false,skill:false,question:false,apply_patch:false,lsp:false};

/* Один настоящий запрос через тот же путь, что и чат. */
async function probe(model,limit){
  let sid=null;const t0=Date.now();
  try{
    const s=await O.api('POST','/session',{title:'OCM: проверка связи'},{timeout:20000});
    sid=s&&s.id;if(!sid)throw new Error('no session');
    O.hidden.add(sid);
    const agent=S.agents.some(a=>a.name==='liry-voice')?'liry-voice':'build';
    await O.api('POST','/session/'+sid+'/prompt_async',{messageID:O.mid(),agent,model,tools:OFF,system:'Reply with the single word OK.',parts:[{type:'text',text:'OK?'}]},{timeout:20000});
    while(Date.now()-t0<limit){
      await sleep(600);
      const arr=await O.api('GET','/session/'+sid+'/message',null,{timeout:10000});
      const a=(Array.isArray(arr)?arr:[]).filter(x=>x.info&&x.info.role==='assistant').pop();
      if(a){
        const e=a.info.error;
        if(e)return{ok:false,error:(e.data&&e.data.message)||e.message||e.name};
        if((a.parts||[]).some(p=>(p.type==='text'||p.type==='reasoning')&&String(p.text||'').trim()))return{ok:true,ms:Date.now()-t0};
      }
      const st=await O.api('GET','/session/status',null,{timeout:5000}).catch(()=>null);
      const mine=st&&st[sid];
      if(mine&&mine.type==='retry')return{ok:false,error:mine.message||'retry'};
    }
    return{ok:false,error:'timeout'};
  }catch(e){return{ok:false,error:e.message}}
  finally{
    if(sid){
      O.api('POST','/session/'+sid+'/abort',{},{timeout:5000}).catch(()=>{}).then(()=>O.api('DELETE','/session/'+sid,null,{timeout:10000})).catch(()=>{});
      S.sessions=S.sessions.filter(x=>x.id!==sid);
    }
  }
}

let el=null,hideT=null,run=0;
function close(){clearTimeout(hideT);if(el){el.remove();el=null}}
function show(state,title,detail,acts,ttl){
  close();
  el=h('div',{class:'aichk '+state,role:'status'},
    state==='busy'?h('span',{class:'spin'}):h('span',{class:'aichk-ic'},O.icon(state==='ok'?'check':'alert')),
    h('div',{class:'aichk-t'},h('b',null,title),detail?h('span',null,detail):null),
    h('button',{class:'aichk-x','aria-label':O.tr('Close','Закрыть'),onclick:close},O.icon('x')),
    acts?h('div',{class:'aichk-acts'},...acts):null);
  document.body.append(el);
  if(ttl)hideT=setTimeout(close,ttl);
}
const same=(a,b)=>a&&b&&a.providerID===b.providerID&&a.modelID===b.modelID;
const label=m=>{const i=O.allModels().find(x=>x.pid===m.providerID&&x.mid===m.modelID);return(i&&i.name)||m.modelID};
const secs=ms=>(ms/1000).toFixed(1).replace('.',O.tr('.',','))+' '+O.tr('s','с');

O.aiCheck=async()=>{
  if(O.store.get('aiCheck',true)===false)return;
  const id=++run;
  for(let i=0;i<120&&!(S.up&&S.model&&S.providers.length);i++){await sleep(500);if(id!==run)return}
  if(!S.up||!S.model||S.model.providerID==='liry-device')return;
  const first={providerID:S.model.providerID,modelID:S.model.modelID},nick=O.nick?O.nick():'';
  const alive=()=>id===run&&same(S.model,first);       // пользователь сам сменил модель — не мешаем
  show('busy',O.tr('Checking the AI…','Проверяю ответ ИИ…'),label(first));
  const r=await probe(first,45000);
  if(!alive())return close();
  if(r.ok)return show('ok',(nick?nick+', ':'')+O.tr('the AI is answering',nick?'ИИ на связи':'ИИ на связи'),label(first)+' · '+secs(r.ms),null,2800);
  const why=O.humanError(r.error);
  const rest=O.allModels().filter(x=>x.pid!=='liry-device'&&(!O.modelOnline||O.modelOnline(x))&&(O.isModelFree(x)||x.isCustom)&&!(x.pid===first.providerID&&x.mid===first.modelID));
  rest.sort((a,b)=>(a.pid===first.providerID)-(b.pid===first.providerID));   // сначала другой провайдер
  for(const c of rest.slice(0,2)){
    show('busy',label(first)+O.tr(' is silent',' не отвечает'),O.tr('Trying ','Пробую ')+c.name);
    const t=await probe({providerID:c.pid,modelID:c.mid},30000);
    if(!alive())return close();
    if(t.ok){O.setModel(c.pid,c.mid);run++;return show('ok',O.tr('Switched to ','Переключила на ')+c.name,label(first)+': '+why.title.toLowerCase(),null,6000)}
  }
  show('fail',why.title,why.detail,[
    h('button',{class:'btn sm pri',onclick:()=>{close();O.openModels()}},O.tr('Another model','Другая модель')),
    h('button',{class:'btn sm',onclick:()=>{close();O.aiCheck()}},O.tr('Retry','Повторить'))]);
};
O.aiCheckClose=close;
O.on('send',close);
})();
