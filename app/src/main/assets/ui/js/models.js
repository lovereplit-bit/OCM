// Локальные модели: подборка и поиск по Hugging Face. Размер и sha256 берутся у самого Hugging Face.
(() => {
  const O=window.OCM, h=O.h;
  const HF='https://huggingface.co';
  // [репозиторий, название, примерный вес МБ, раздел, о чём]
  const PICKS=[
    ['Qwen/Qwen2.5-0.5B-Instruct-GGUF','Qwen 2.5 · 0.5B',400,'text','самая лёгкая'],
    ['Qwen/Qwen2.5-Coder-0.5B-Instruct-GGUF','Qwen 2.5 Coder · 0.5B',491,'text','код, быстрая'],
    ['ggml-org/gemma-3-1b-it-GGUF','Gemma 3 · 1B',810,'text','общие задачи'],
    ['bartowski/Llama-3.2-1B-Instruct-GGUF','Llama 3.2 · 1B',810,'text','общие задачи'],
    ['bartowski/Qwen2.5-Coder-1.5B-Instruct-GGUF','Qwen 2.5 Coder · 1.5B',990,'text','код'],
    ['bartowski/SmolLM2-1.7B-Instruct-GGUF','SmolLM2 · 1.7B',1060,'text','английский'],
    ['Qwen/Qwen2.5-1.5B-Instruct-GGUF','Qwen 2.5 · 1.5B',1117,'text','русский язык'],
    ['bartowski/gemma-2-2b-it-GGUF','Gemma 2 · 2B',1710,'text','общие задачи'],
    ['bartowski/Llama-3.2-3B-Instruct-GGUF','Llama 3.2 · 3B',2020,'text','умнее, медленнее'],
    ['Qwen/Qwen2.5-3B-Instruct-GGUF','Qwen 2.5 · 3B',2100,'text','русский язык'],
    ['bartowski/Phi-3.5-mini-instruct-GGUF','Phi 3.5 mini',2400,'text','рассуждения'],
    ['second-state/stable-diffusion-v1-5-GGUF','Stable Diffusion 1.5',1567,'image','картинки']
  ];
  const nameOf=id=>{const m=/^(?:hf|sdhf):([^:]+):([^:]+):/.exec(id);return m?m[2].replace(/\.gguf$/i,''):id};
  const aliasOf=id=>nameOf(id);
  const mine=()=>O.store.get('local_models',[]);
  const remember=(id,title,mb,kind)=>O.store.set('local_models',[{id,title,mb,kind},...mine().filter(x=>x.id!==id)].slice(0,12));
  let running='', label='', active='';
  const update=text=>{label=text;document.querySelectorAll('.local-state').forEach(el=>el.textContent=text)};
  O.modelOnline=x=>x.pid!=='liry-device'||x.mid===active;
  const resetSelection=()=>{ if(O.S.model?.providerID==='liry-device'){O.pickDefaults();O.bus.emit('meta')} };
  O.on('local_model',async d=>{
    if(d.id!==running)return;
    if(d.state==='loading')return update(d.message);
    if(d.state==='error'){active='';running='';resetSelection();update(d.message);O.toast(d.message);O.bus.emit('meta');return}
    if(d.state==='image'){O.store.set('localImage',true);running='';update('Модель готова. Попросите Лири нарисовать картинку.');return}
    const alias=aliasOf(d.id), title=mine().find(x=>x.id===d.id)?.title||alias;
    try{
      active=alias;
      const result=await O.saveProviderConfig('liry-device',{name:'На телефоне',npm:'@ai-sdk/openai-compatible',
        options:{baseURL:'http://127.0.0.1:18592/v1',apiKey:d.key},
        models:{[alias]:{name:title,tool_call:true,limit:{context:8192,output:2048},cost:{input:0,output:0}}}},d.key);
      if(running!==d.id)return;
      if(!result.loaded)throw Error('Модель загружена. Перезапустите сервер и откройте её снова.');
      O.setModel('liry-device',alias);update(title+' · на телефоне');O.toast(label);
    }catch(e){update(e.message)}
  });

  async function hf(path){
    const r=await O.extFetch(HF+path,{timeout:20000});
    if(!r.ok)throw Error(r.status===404?'Модель не найдена на Hugging Face':'Hugging Face не отвечает ('+(r.status||'сеть')+')');
    return r.data;
  }
  const SAFE=/^[A-Za-z0-9._-]{1,120}$/;
  /** GGUF-файлы репозитория с размером и контрольной суммой. */
  async function files(repo){
    const list=await hf('/api/models/'+repo+'/tree/main');
    return (Array.isArray(list)?list:[]).filter(f=>f.type==='file'&&SAFE.test(f.path)&&/\.gguf$/i.test(f.path)&&!/mmproj|-of-\d{5}/i.test(f.path)&&/^[0-9a-f]{64}$/.test(f.lfs?.oid||''))
      .map(f=>({file:f.path,sha:f.lfs.oid,mb:Math.round((f.lfs.size||f.size)/1048576)})).sort((a,b)=>a.mb-b.mb);
  }

  function start(id,title,mb,kind){
    remember(id,title,mb,kind);running=id;active='';resetSelection();update('Подготовка…');OC.localModel(id);
  }
  async function confirmStart(id,title,mb,kind){
    const extra=kind==='image'?'При первом запуске соберётся sd-cli: нужно несколько ГБ и много времени.':'Модели нужен свободный объём памяти примерно в полтора раза больше веса.';
    if(await O.confirm(title,'Скачать и запустить на телефоне? '+mb+' МБ. '+extra,'Скачать'))start(id,title,mb,kind);
  }

  function chooseFile(repo,title,kind,maxMb){
    const box=h('div',{class:'lcx-page'},h('p',{class:'mut s'},'Загружаю список файлов…'));
    const sheet=O.sheet(title,box,{hud:true});
    files(repo).then(all=>{
      const fit=all.filter(f=>f.mb<=maxMb);
      const best=fit.find(f=>/q4_k_m/i.test(f.file))||fit.find(f=>/q4_0/i.test(f.file));
      box.replaceChildren(h('p',{class:'mut s'},repo+' · совет: Q4_K_M — лучший баланс веса и качества.'),
        ...(fit.length?fit.map(f=>O.listRow('download',f.file.replace(/\.gguf$/i,''),f.mb+' МБ'+(best===f?' · советуем':''),O.icon('chevR'),()=>{
          sheet.close();confirmStart((kind==='image'?'sdhf':'hf')+':'+repo+':'+f.file+':'+f.sha,f.file.replace(/\.gguf$/i,''),f.mb,kind)}))
        :[h('p',{class:'mut'},all.length?'Все файлы тяжелее фильтра. Увеличьте лимит.':'В репозитории нет подходящих GGUF-файлов.')]));
    }).catch(e=>box.replaceChildren(h('p',{class:'lcx-err'},e.message)));
  }

  O.openLocalModels=()=>{
    let images=false,seq=0;
    const list=h('div'), found=h('div'), saved=h('div'), status=h('p',{class:'local-state mut s'},label);
    const limit=h('input',{type:'range',min:400,max:4000,step:100,value:2500,oninput:()=>draw()});
    const caption=h('span'), tabs=h('div',{class:'lc-choice'});
    const q=h('input',{type:'search',placeholder:'Поиск на Hugging Face',autocapitalize:'off',spellcheck:false});
    const search=h('div',{class:'lcx-page'},q,found);
    let timer=0;
    q.addEventListener('input',()=>{clearTimeout(timer);timer=setTimeout(find,500)});
    async function find(){
      const text=q.value.trim(),my=++seq;
      if(text.length<2){found.replaceChildren();return}
      found.replaceChildren(h('p',{class:'mut s'},'Ищу…'));
      try{
        const res=await hf('/api/models?filter=gguf&sort=downloads&direction=-1&limit=20&search='+encodeURIComponent(text));
        if(my!==seq)return;
        const rows=(Array.isArray(res)?res:[]).filter(m=>/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(m.id||''));
        found.replaceChildren(...(rows.length?rows.map(m=>O.listRow('download',m.id.split('/')[1],m.id.split('/')[0]+' · загрузок: '+(m.downloads||0),O.brandIcon(m.id)||O.icon('chevR'),()=>chooseFile(m.id,m.id.split('/')[1],'text',+limit.value))):[h('p',{class:'mut s'},'Ничего не найдено.')]));
      }catch(e){if(my===seq)found.replaceChildren(h('p',{class:'lcx-err'},e.message))}
    }
    function draw(){
      const max=+limit.value;
      caption.textContent='До '+max+' МБ';
      tabs.replaceChildren(...['Текст','Изображения'].map((t,i)=>h('button',{'aria-pressed':String(images===!!i),onclick:()=>{images=!!i;draw()}},t)));
      const kind=images?'image':'text';
      search.style.display=images?'none':'';
      const own=mine().filter(x=>x.kind===kind);
      saved.replaceChildren(...(own.length?[h('div',{class:'lcx-label'},'Скачанные'),...own.map(x=>O.listRow('cpu',x.title,x.mb+' МБ',O.icon('chevR'),()=>start(x.id,x.title,x.mb,x.kind)))]:[]));
      const rows=PICKS.filter(p=>p[3]===kind&&p[2]<=max);
      list.replaceChildren(h('div',{class:'lcx-label'},'Подборка'),...(rows.length?rows.map(([repo,title,mb,,note])=>O.listRow('download',title,'≈ '+mb+' МБ · '+note,O.brandIcon(repo)||O.icon('chevR'),()=>chooseFile(repo,title,kind,max))):[h('p',{class:'mut'},'Увеличьте лимит размера')]));
    }
    draw();
    O.sheet(O.tr('Local models','Локальные модели'),h('div',{class:'lc-catalog'},tabs,
      h('label',{class:'lc-range'},caption,limit),saved,list,search,status,
      h('p',{class:'mut s'},'GGUF · ARM64. Файлы остаются на телефоне. Маленькие модели слабее облачных и не всегда справляются с инструментами.'),
      h('button',{class:'btn wide',onclick:()=>{OC.localModel('stop');active=running='';resetSelection();update('Остановлено');O.bus.emit('meta')}},O.tr('Stop','Остановить'))),{hud:true});
  };
})();
