(() => {
  const O=window.OCM, h=O.h;
  const catalog=[
    ['coder','Qwen 2.5 Coder · 0.5B',491],
    ['qwen','Qwen 2.5 Instruct · 1.5B',1117],
    ['sd','Stable Diffusion 1.5',1567]
  ];
  let running='', label='', active='';
  const update=text=>{label=text;document.querySelectorAll('.local-state').forEach(el=>el.textContent=text)};
  O.modelOnline=x=>x.pid!=='liry-device'||x.mid===active;
  const resetSelection=()=>{
    if(O.S.model?.providerID==='liry-device'){O.pickDefaults();O.bus.emit('meta')}
  };
  O.on('local_model',async d=>{
    if(d.id!==running)return;
    if(d.state==='loading')return update(d.message);
    if(d.state==='error'){active='';running='';resetSelection();update(d.message);O.toast(d.message);O.bus.emit('meta');return}
    if(d.state==='image'){
      O.store.set('localImage',true);running='';update('Модель готова. Попросите Лири нарисовать картинку.');return;
    }
    const name=catalog.find(row=>row[0]===d.id)[1];
    try{
      active=d.id;
      const result=await O.saveProviderConfig('liry-device',{name:'На телефоне',npm:'@ai-sdk/openai-compatible',
        options:{baseURL:'http://127.0.0.1:18592/v1',apiKey:d.key},
        models:{[d.id]:{name,tool_call:true,limit:{context:8192,output:2048},cost:{input:0,output:0}}}},d.key);
      if(running!==d.id)return;
      if(!result.loaded)throw Error('Модель загружена. Перезапустите сервер и откройте её снова.');
      O.setModel('liry-device',d.id);update(name+' · на телефоне');O.toast(label);
    }catch(e){update(e.message)}
  });
  O.openLocalModels=()=>{
    let images=false;
    const list=h('div'), status=h('p',{class:'local-state mut s'},label);
    const limit=h('input',{type:'range',min:500,max:2000,step:100,value:2000,oninput:()=>draw()});
    const caption=h('span'), tabs=h('div',{class:'lc-choice'});
    function draw(){
      caption.textContent=O.tr('Up to ','До ')+limit.value+' МБ';
      tabs.replaceChildren(...[O.tr('Text','Текст'),O.tr('Images','Изображения')].map((t,i)=>h('button',{'aria-pressed':String(images===!!i),onclick:()=>{images=!!i;draw()}},t)));
      list.replaceChildren();
      for(const [id,title,mb] of catalog){
        if((id==='sd')!==images||mb>+limit.value)continue;
        list.append(O.listRow('download',title,'Hugging Face · '+mb+' МБ',O.icon('chevR'),async()=>{
          if(!await O.confirm(title,'Скачать и запустить на телефоне? '+mb+' МБ. '+(images?'Установятся инструменты сборки и sd-cli. Нужно несколько ГБ и много времени.':'Движок llama.cpp · ещё 20 МБ.')+' Текущая локальная модель остановится.','Запустить'))return;
          running=id;active='';resetSelection();update('Подготовка…');OC.localModel(id);
        }));
      }
      if(!list.children.length)list.append(h('p',{class:'mut'},O.tr('Raise size limit','Увеличьте лимит размера')));
    }
    draw();
    O.sheet(O.tr('Local models','Локальные модели'),h('div',{class:'lc-catalog'},tabs,
      h('label',{class:'lc-range'},caption,limit),list,status,
      h('p',{class:'mut s'},'GGUF · ARM64 · Экспериментально. После перезапуска откройте модель здесь снова. Файлы останутся на устройстве.'),
      h('button',{class:'btn wide',onclick:()=>{OC.localModel('stop');active=running='';resetSelection();update('Остановлено');O.bus.emit('meta')}},O.tr('Stop','Остановить'))),{hud:true});
  };
})();

(() => {
  const O=window.OCM,h=O.h;
  const field=(placeholder,type='text')=>h('input',{placeholder,type,autocomplete:'off'});
  async function request(url,token,path,method='GET',body){
    if(!/^https:\/\//.test(url)||!token)throw Error('Нужны адрес Worker (HTTPS) и токен');
    const r=await O.extFetch(url+path,{method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body,timeout:25000});
    if(!r.ok)throw Error(r.data?.error||'Ошибка '+r.status);
    return r.data;
  }
  O.openSharedApi=()=>{
    if(!O.isAdmin())return;
    const cfg=O.newsCfg.get(),base=cfg.url.replace(/\/+$/,'');
    const id=field('Псевдоним · a–z, 0–9, дефис'),url=field('https://api.openai.com/v1'),model=field('ID модели'),key=field('Ключ провайдера','password');
    const list=h('div'), status=h('p',{class:'mut s'});
    async function refresh(){
      try{
        const {data}=await request(base,cfg.token,'/v1/models');
        list.replaceChildren(...data.map(x=>O.listRow('trash',x.id,x.online?'Доступна':'Нет ответа',null,async()=>{
          if(!await O.confirm('Удалить модель?',x.id,'Удалить',true))return;
          try{await request(base,cfg.token,'/manage/'+x.id,'DELETE');await refresh()}catch(e){status.textContent=e.message}
        })));
      }catch(e){status.textContent=e.message}
    }
    const save=h('button',{class:'btn pri wide',onclick:async()=>{
      save.disabled=true;
      try{
        const result=await request(base,cfg.token,'/manage/'+encodeURIComponent(id.value.trim()),'PUT',{url:url.value.trim(),model:model.value.trim(),key:key.value.trim()});
        key.value='';status.textContent=result.online?'Модель доступна':'Сохранена, но не отвечает';await refresh();
      }catch(e){status.textContent=e.message}finally{save.disabled=false}
    }},'Сохранить и проверить');
    O.sheet('Общий API',h('div',{class:'lc-catalog'},h('p',null,'Worker из настроек ленты. Проверка каждые 5 минут расходует квоту провайдера.'),id,url,model,key,status,save,list),{hud:true});refresh();
  };
  let online=new Set();
  const old=O.modelOnline;
  O.modelOnline=x=>old(x)&&(x.pid!=='liry-shared'||online.has(x.mid));
  async function sync(base,token,install){
    const {data}=await request(base,token,'/v1/models');
    const ids=data.filter(x=>x.online).map(x=>x.id);
    online=new Set(ids);
    const models=Object.fromEntries(ids.map(name=>[name,{name,tool_call:true}]));
    const prev=O.readCfgObj().provider?.['liry-shared'];
    if(install||ids.some(id=>!prev?.models?.[id])){
      await O.saveProviderConfig('liry-shared',{npm:'@ai-sdk/openai-compatible',name:'Общие модели',options:{baseURL:base+'/v1',apiKey:token},models},token);
    }
    O.bus.emit('meta');
    return ids.length;
  }
  O.openMember=()=>{
    const url=field('https://…workers.dev'),token=field('Токен участника','password'),status=h('p',{class:'mut'});
    const button=h('button',{class:'btn pri wide',onclick:async()=>{
      button.disabled=true;
      try{status.textContent='Доступно моделей · '+await sync(url.value.trim().replace(/\/+$/,''),token.value.trim(),true)}
      catch(e){status.textContent=e.message}finally{button.disabled=false}
    }},'Подключить');
    O.sheet('Общие модели',h('div',{class:'lc-catalog'},h('p',null,'Сообщения выбранной модели получат сервер администратора и его провайдер.'),url,token,button,status),{hud:true});
  };
  const poll=async()=>{
    if(document.hidden||!O.S.up)return;
    const opts=O.readCfgObj().provider?.['liry-shared']?.options;
    if(opts?.baseURL&&opts.apiKey)try{await sync(opts.baseURL.replace(/\/v1$/,''),opts.apiKey,false)}catch{online.clear();O.bus.emit('meta')}
  };
  O.refreshShared=poll;
  setInterval(poll,300000);
})();
