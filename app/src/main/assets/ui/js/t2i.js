// Картинки по просьбе текстовой модели. Внутри Linux она запускает `liry-image`, команда кладёт заявку
// в /tmp/liry-t2i, приложение само идёт к картиночной модели (ключи остаются у него) и кладёт ответ рядом.
(function(){
const O=window.OCM;
const DIR='/tmp/liry-t2i';
const taken=new Set();
function pick(list,want){
  const w=String(want||'').trim().toLowerCase();
  if(w)return list.find(m=>m.id.toLowerCase()===w||m.mid.toLowerCase()===w||String(m.name).toLowerCase()===w)||null;
  const last=O.store.get('t2i.last','');
  return list.find(m=>m.id===last)||list[0]||null;
}
async function handle(req){
  const list=O.imggen.models();
  if(req.op==='list')return{ok:true,models:list.map(m=>({id:m.id,name:m.name,size:m.size}))};
  const model=pick(list,req.model);
  if(!model)return{ok:false,error:list.length?'No such image model: '+req.model+'. Run liry-image --list.'
    :'No image model is connected. The user can add one in Liry Code: model list, then add a provider with an image model.'};
  let prompt=String(req.prompt||'').trim();
  if(!prompt)return{ok:false,error:'Empty prompt'};
  if(O.imggen.hasCyrillic(prompt))prompt=await O.imggen.rewrite(prompt);
  O.toast(O.tr('Liry is drawing: ','Лири рисует: ')+model.name,2600);
  const src=await O.imggen.generate(model.pid,model.mid,prompt);
  O.store.set('t2i.last',model.id);
  return{ok:true,src,model:model.id,prompt};
}
async function serve(name){
  const id=name.slice(0,-4),path=DIR+'/'+name;
  const r=O.native.readText(path);
  O.native.fs('delete',path);
  let out;
  try{if(!r||!r.ok)throw new Error((r&&r.err)||'Cannot read the request');out=await handle(JSON.parse(r.text))}
  catch(e){out={ok:false,error:String((e&&e.message)||e)}}
  O.native.writeText(DIR+'/'+id+'.res',JSON.stringify(out));
}
function poll(){
  if(!O.imggen||!O.imggen.models||!O.S.up)return;
  const busy=Object.values(O.S.status||{}).some(s=>s&&s.type!=='idle');
  if(document.hidden&&!busy)return;
  let l;try{l=O.native.ls(DIR)}catch(_){return}
  for(const it of (l&&l.items)||[]){
    if(it.dir||!/^[a-z0-9]{6,32}\.req$/.test(it.name)||taken.has(it.name))continue;
    taken.add(it.name);serve(it.name);
  }
}
O.t2i={poll,pick};
setInterval(poll,1500);
// экран не гаснет, только пока есть работа: ответ, картинка или голосовой чат
let awake=null;
function wake(){
  const on=Object.values(O.S.status||{}).some(s=>s&&s.type!=='idle')
    ||!!O.voiceOpen||!!document.querySelector('.ig-card.ig-prep,.ig-card.ig-gen');
  if(on!==awake){awake=on;O.native.keepAwake&&O.native.keepAwake(on)}
}
setInterval(wake,2000);
})();
