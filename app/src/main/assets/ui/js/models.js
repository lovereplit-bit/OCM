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
