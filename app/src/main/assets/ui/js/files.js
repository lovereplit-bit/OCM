(function(){
const O=window.OCM,h=O.h,S=O.S,api=O.api,bus=O.bus;
let treeEl,titleEl,exp=new Set(),cache=new Map(),gst={},filterQuery='';
const sortN=a=>a.sort((x,y)=>(x.type===y.type?0:x.type==='directory'?-1:1)||x.name.localeCompare(y.name));
const absOf=n=>n.absolute||O.joinPath(S.dir,n.path);
const DK=window.LiryDesktop;
const PRESET_DIRS=DK?[
  {label:'Мои проекты',icon:'folder',path:DK.projects},
  {label:'Загрузки',icon:'download',path:DK.home+'/Downloads'},
  {label:'Документы',icon:'document',path:DK.home+'/Documents'},
  {label:'Домашняя',icon:'folder',path:DK.home}
]:[
  {label:'Загрузки',icon:'download',path:'/storage/emulated/0/Download'},
  {label:'Документы',icon:'document',path:'/storage/emulated/0/Documents'},
  {label:'Галерея',icon:'image',path:'/storage/emulated/0/DCIM'},
  {label:'Liry Code',icon:'bot',path:'/storage/emulated/0/OpenCode'},
  {label:'Дом (/root)',icon:'folder',path:'/root'},
  {label:'SD-карта',icon:'folder',path:'/storage/emulated/0'}
];
O.filesInit=root=>{
  titleEl=h('b',{class:'grow',style:{overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}},'Файлы');
  treeEl=h('div',{id:'tree',class:'modern-tree'});
  const searchInp=h('input',{class:'files-search-inp',placeholder:'Поиск в проекте...',oninput:e=>{filterQuery=e.target.value.toLowerCase().trim();search()}});
  const searchWrap=h('div',{class:'files-search-wrap hide'},O.icon('search'),searchInp,
    h('button',{class:'ibtn s',style:{marginLeft:'auto'},onclick:()=>{searchInp.value='';filterQuery='';search()}},O.icon('x')));
  const toggleSearch=()=>{searchWrap.classList.toggle('hide');if(!searchWrap.classList.contains('hide'))setTimeout(()=>searchInp.focus(),50);else{searchInp.value='';filterQuery='';search()}};

  const pathInp=h('input',{
    class:'files-path-inp mono',
    placeholder:DK?'Путь к папке':'Введите путь (напр. /sdcard/Download)...',
    value:S.dir||'/root',
    onkeydown:e=>{if(e.key==='Enter')applyPath(pathInp.value)}
  });
  const pathApplyBtn=h('button',{
    class:'btn sm pri',
    style:{padding:'3px 10px',fontSize:'12px',borderRadius:'8px',marginLeft:'auto',flexShrink:0},
    onclick:()=>applyPath(pathInp.value)
  },'Перейти');

  const pathBar=h('div',{class:'files-path-bar'},
    O.icon('folder'),
    pathInp,
    pathApplyBtn
  );

  const syncPathUi=()=>{
    const d=S.dir||'/root';
    pathInp.value=d;
    titleEl.textContent=O.basename(d)||'/';
  };

  const applyPath=async p=>{
    let target=String(p||'').trim();
    const home=DK?DK.home:'/root';
    if(!target)target=home;
    if(target.startsWith('~/'))target=home+'/'+target.slice(2);
    if(DK?.platform==='win32'){
      target=target.replace(/\//g,'\\');
      if(!/^[A-Za-z]:\\|^\\\\/.test(target)){O.toast('Укажите полный путь к папке');return}
      if(!/^[A-Za-z]:\\$/.test(target))target=target.replace(/\\+$/,'');
    }else target=target.replace(/\/+$/,'')||'/';
    if(!O.isAbs(target))target='/'+target;
    const probe=O.native.ls&&O.native.ls(target);
    if(probe&&probe.ok===false){O.toast('Нет такой папки: '+target,3000);return}
    try{
      await O.setDir(target);
      syncPathUi();
      O.toast('Рабочая папка: '+target,1500);
    }catch(e){
      O.toast('Ошибка смены папки: '+e.message,3000);
    }
  };

  root.append(
    h('div',{class:'pane-h'},
      h('button',{class:'ibtn s',title:'Быстрые папки',onclick:()=>O.actions('Быстрые папки',PRESET_DIRS.map(pd=>({icon:pd.icon,label:pd.label,sub:pd.path,fn:()=>applyPath(pd.path)})))},O.icon('folder')),
      titleEl,
      h('button',{class:'ibtn s',title:'Поиск',onclick:toggleSearch},O.icon('search')),
      h('button',{class:'ibtn s',title:'Веб-предпросмотр',onclick:()=>O.openPreview&&O.openPreview(S.dir)},O.icon('globe')),
      h('button',{class:'ibtn s',title:'Создать файл или папку',onclick:()=>O.actions('Создать',[{icon:'plus',label:'Новый файл',fn:()=>newEntry('',false)},{icon:'folder',label:'Новая папка',fn:()=>newEntry('',true)}])},O.icon('plus')),
      h('button',{class:'ibtn s',title:'Обновить',onclick:()=>O.refreshFiles(true)},O.icon('refresh'))
    ),
    pathBar,
    searchWrap,
    treeEl
  );
  bus.on('files',O.debounce(()=>O.refreshFiles(false),600));
  bus.on('dir',()=>{
    exp.clear();cache.clear();gst={};S.gstatus=gst;treeEl.textContent='';
    searchInp.value=filterQuery='';found=null;searchSeq++;clearTimeout(searchT);
    searchWrap.classList.add('hide');syncPathUi();
  });
  bus.on('idle',()=>O.refreshFiles(false))};
let refreshId=0;
async function list(p){
  const dir=S.dir,key='files:'+dir+':'+p;
  for(const t of p==='.'?['.','']:[p]){
    try{
      const n=await api('GET','/file?path='+encodeURIComponent(t),null,{dir});
      if(dir!==S.dir)return;
      cache.set(p,sortN(n));O.kv.set(key,n);return;
    }catch(e){}
  }
  const c=await O.kv.get(key);
  if(dir===S.dir&&c)cache.set(p,sortN(c));
}
O.refreshFiles=async force=>{
  const id=++refreshId,dir=S.dir;
  titleEl.textContent=O.basename(dir)||'/';
  if(force)cache.clear();
  await Promise.all(['.',...exp].map(list));
  if(dir!==S.dir||id!==refreshId)return;
  draw();
  try{
    const st=await api('GET','/file/status');
    if(dir!==S.dir||id!==refreshId)return;
    gst={};(st||[]).forEach(f=>gst[f.path]=f.status);S.gstatus=gst;
    draw();
  }catch{}
};
function draw(){
  const fr=document.createDocumentFragment();
  if(filterQuery){
    let matches=found;
    if(!matches){matches=[];const searchWalk=p=>{(cache.get(p)||[]).forEach(n=>{
      if(n.name.toLowerCase().includes(filterQuery))matches.push(n);
      if(n.type==='directory')searchWalk(n.path);
    })};searchWalk('.')}
    if(!matches.length){
      fr.append(h('div',{class:'mut',style:{padding:'24px',textAlign:'center'}},'Ничего не найдено по запросу "'+filterQuery+'"'));
    }else{
      matches.forEach(n=>{
        const isDir=n.type==='directory',st=gst[n.path],isHtml=!isDir&&(n.name.endsWith('.html')||n.name.endsWith('.htm'));
        const row=h('div',{class:'tn file-row-modern'+(n.ignored?' ign':'')+(st==='modified'?' m':st==='added'?' a':''),style:{paddingLeft:'12px'}},
          O.fileIcon(n.name,isDir,false),
          h('div',{class:'grow',style:{overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',marginLeft:'6px'}},
            h('span',{class:'nm'},n.name),
            h('span',{class:'mut s',style:{display:'block',fontSize:'11px'}},n.path)
          ),
          isHtml?h('button',{class:'ibtn s file-preview-quick-btn',title:'Веб-предпросмотр',onclick:e=>{e.stopPropagation();O.openPreview(absOf(n))}},O.icon('globe')):null,
          st?h('span',{class:'s'},st==='added'?'A':st==='deleted'?'D':'M'):null
        );
        press(row,n,()=>{if(isDir)nodeActions(n);else O.openFile(n)});
        fr.append(row);
      });
    }
    treeEl.textContent='';treeEl.append(fr);
    return;
  }
  const walk=(p,depth)=>{(cache.get(p)||[]).forEach(n=>{
    const isDir=n.type==='directory',isOpen=isDir&&exp.has(n.path),st=gst[n.path];
    const isHtml=!isDir&&(n.name.endsWith('.html')||n.name.endsWith('.htm'));
    const row=h('div',{class:'tn file-row-modern'+(n.ignored?' ign':'')+(st==='modified'?' m':st==='added'?' a':''),style:{paddingLeft:(10+depth*14)+'px'}},
      isDir?O.icon(isOpen?'chevD':'chevR'):h('span',{style:{width:'20px',flex:'none'}}),
      O.fileIcon(n.name,isDir,isOpen),
      h('span',{class:'nm grow'},n.name),
      isHtml?h('button',{class:'ibtn s file-preview-quick-btn',title:'Веб-предпросмотр',onclick:e=>{e.stopPropagation();O.openPreview(absOf(n))}},O.icon('globe')):null,
      st?h('span',{class:'s'},st==='added'?'A':st==='deleted'?'D':'M'):null);
    press(row,n,async()=>{
      if(isDir){if(exp.has(n.path))exp.delete(n.path);else{exp.add(n.path);if(!cache.has(n.path))await list(n.path)}draw()}else O.openFile(n)});
    fr.append(row);if(isOpen)walk(n.path,depth+1)})};
  walk('.',0);treeEl.textContent='';treeEl.append(fr);
  if(!treeEl.firstChild)treeEl.append(h('div',{class:'mut',style:{padding:'24px',textAlign:'center'}},'Файлов пока нет'))}
function press(row,n,tap){let lp=null,fired=false,x=0,y=0;const stop=()=>clearTimeout(lp);
  row.addEventListener('pointerdown',e=>{fired=false;if(e.pointerType==='mouse')return;x=e.clientX;y=e.clientY;stop();lp=setTimeout(()=>{fired=true;nodeActions(n)},480)});
  row.addEventListener('pointermove',e=>{if(Math.abs(e.clientX-x)>10||Math.abs(e.clientY-y)>10)stop()});
  ['pointerup','pointerleave','pointercancel'].forEach(ev=>row.addEventListener(ev,stop));
  row.addEventListener('contextmenu',e=>{e.preventDefault();stop();if(!fired)nodeActions(n);fired=true});
  if(DK){
    row.tabIndex=0;
    row.onkeydown=e=>{
      if(e.target!==row)return;
      if(e.key==='Enter'){e.preventDefault();tap()}
      if(e.key==='ContextMenu'||(e.shiftKey&&e.key==='F10')){e.preventDefault();nodeActions(n)}
    };
  }
  row.addEventListener('click',()=>{if(!fired)tap()})}
O.findFiles=async(query,limit,filesOnly=false)=>{
  const dir=S.dir;
  const url='/find/file?query='+encodeURIComponent(query)+'&limit='+limit+(filesOnly?'&type=file':'');
  if(!DK)return api('GET',url);
  try{
    const paths=await api('GET',url,null,{timeout:1200});
    if(Array.isArray(paths)&&paths.length)return paths.map(p=>p.replace(/\\/g,'/'));
  }catch{}
  return window.LiryNative.invoke('findFiles',[dir,query,filesOnly,limit]);
};
let searchT=0,searchSeq=0,found=null;
function search(){clearTimeout(searchT);const q=filterQuery,seq=++searchSeq;found=null;draw();if(!q)return;
  searchT=setTimeout(async()=>{try{const r=await O.findFiles(q,80);
    if(seq!==searchSeq)return;found=(r||[]).map(p=>{const dir=p.endsWith('/'),path=p.replace(/\/$/,'');return{path,name:O.basename(path),type:dir?'directory':'file'}})}catch(e){}
    if(seq===searchSeq)draw()},220)}
function nodeActions(n){const isDir=n.type==='directory',abs=absOf(n);
  const isHtml=!isDir&&(n.name.endsWith('.html')||n.name.endsWith('.htm'));
  O.actions(n.name,[
    {label:'Спросить агента об этом',icon:'at',fn:()=>O.addMention(abs,isDir)},
    (isDir||isHtml)?{label:'Веб-предпросмотр (внутри)',icon:'globe',fn:()=>O.openPreview(abs)}:null,
    isDir?{label:'Новый файл здесь',icon:'plus',fn:()=>newEntry(n.path,false)}:null,
    isDir?{label:'Новая папка здесь',icon:'folder',fn:()=>newEntry(n.path,true)}:null,
    {label:'Переименовать',icon:'edit',fn:async()=>{const v=await O.ask('Переименование',null,n.name);if(!v||v===n.name)return;const r=O.native.fs('rename',abs,v);r.ok?O.refreshFiles(true):O.toast(r.err||'Не удалось')}},
    DK?{label:'Показать в проводнике',icon:'folder',fn:()=>window.LiryNative.send('showItem',[abs])}:null,
    {label:'Копировать путь',icon:'copy',fn:()=>O.native.copy(abs)},
    {label:'Удалить',icon:'trash',danger:true,fn:async()=>{if(await O.confirm('Удалить '+n.name+'?','Это действие нельзя отменить.','Удалить',true)){const r=O.native.fs('delete',abs);r.ok?O.refreshFiles(true):O.toast(r.err||'Не удалось')}}}].filter(Boolean))}
async function newEntry(dirRel,isDir){const name=await O.ask(isDir?'Новая папка':'Новый файл','Название');if(!name)return;
  if(!name.trim()||/^(\.|\.\.)$|[\\/]/.test(name))return O.toast('Укажите имя без пути');
  const base=dirRel&&dirRel!=='.'?O.joinPath(S.dir,dirRel):S.dir;
  const abs=O.joinPath(base,name);
  if(O.native.ls(base).items?.some(x=>x.name===name))return O.toast('Такое имя уже занято');
  const r=O.native.fs(isDir?'mkdir':'create',abs);
  if(!r.ok)return O.toast(r.err||'Не удалось');if(dirRel)exp.add(dirRel);O.refreshFiles(true);if(!isDir)O.openFile(abs,true)}

O.openFile=async (n,create=false)=>{const rel=typeof n==='string'?n:n.path,abs=typeof n==='string'?(O.isAbs(n)?n:O.joinPath(S.dir,n)):absOf(n);
  const body=h('div',{style:{display:'flex',flexDirection:'column',height:'100%',margin:'-10px -12px -16px'}},h('div',{class:'mut',style:{padding:'20px'}},'Загрузка...'));
  let text=null,editing=create,img=null,area=null,drop=false,error='',original=null;
  const actions=h('span',{style:{display:'flex'}});
  const dirty=()=>editing&&area&&area.value!==text;
  const s=O.sheet(O.basename(abs),body,{full:true,actions,guard:sheet=>{
    if(drop||!dirty())return true;
    O.confirm('Выйти без сохранения?','Изменения в файле пропадут.','Выйти',true).then(ok=>{if(ok){drop=true;sheet.close()}});
    return false}});
  s.box.classList.add('file-sheet');
  const save=async(keepEditing=false)=>{
    if(!area)return;
    if(original!==null){
      const disk=O.native.readText(abs);
      if((!disk.ok||disk.text!==original)&&!await O.confirm('Файл изменился на диске','Перезаписать внешние изменения?','Перезаписать',true))return;
    }
    const value=original?.includes('\r\n')?area.value.replace(/\n/g,'\r\n'):area.value;
    const r=O.native.writeText(abs,value);
    if(r.ok){original=value;text=area.value;editing=keepEditing;O.toast('Сохранено',1200);if(!editing)paint();O.refreshFiles(false)}else O.toast(r.err||'Не удалось сохранить')};
  const stopEdit=async()=>{if(dirty()&&!await O.confirm('Отменить правки?','Изменения в файле пропадут.','Отменить',true))return;editing=false;paint()};
  const paint=()=>{body.textContent='';actions.textContent='';area=null;
    if(text==null){body.append(img?h('div',{style:{padding:'12px',overflow:'auto'}},h('img',{src:img,style:{maxWidth:'100%'}})):h('div',{class:'mut',style:{padding:'20px'}},error||'Бинарный файл — не отображается'));return}
    const isHtml=abs.endsWith('.html')||abs.endsWith('.htm');
    if(isHtml){
      actions.append(h('button',{class:'ibtn',title:'Веб-предпросмотр',onclick:()=>O.openPreview(abs)},O.icon('globe')));
    }
    actions.append(h('button',{class:'ibtn',title:'Спросить агента',onclick:()=>{O.addMention(abs,false);s.close()}},O.icon('at')),h('button',{class:'ibtn',title:'Копировать',onclick:()=>{O.native.copy(area?area.value:text);O.toast('Скопировано',1200)}},O.icon('copy')),
      h('button',{class:'ibtn',title:editing?'Сохранить':'Редактировать',onclick:()=>{if(editing)save();else{editing=true;paint()}}},O.icon(editing?'check':'edit')));
    if(editing){area=h('textarea',{class:'editor',spellcheck:'false'});area.value=text;
      if(DK){
        area.onkeydown=e=>{
          if((e.ctrlKey||e.metaKey)&&e.code==='KeyS'){e.preventDefault();if(!e.repeat&&dirty())save(true)}
          if(e.key==='Tab'&&!e.shiftKey){e.preventDefault();document.execCommand('insertText',false,'  ')}
        };
        requestAnimationFrame(()=>area?.focus());
      }
      body.append(area,h('div',{class:'cmdline'},h('button',{class:'btn grow',onclick:stopEdit},'Отмена'),h('button',{class:'btn pri grow',onclick:()=>save()},'Сохранить')))}
    else body.append(O.codeView(text,abs))};
  const local=O.native.readText(abs);
  if(local.ok&&!local.text.includes('\0')&&!local.text.includes('\ufffd')){
    original=local.text;text=original.replace(/\r\n/g,'\n');paint();return;
  }
  try{const r=await api('GET','/file/content?path='+encodeURIComponent(O.rel(rel)));
    if(r.encoding==='base64'&&(r.mimeType||'').startsWith('image/'))img='data:'+r.mimeType+';base64,'+r.content;
    else if(!local.ok&&typeof r.content==='string'&&r.type==='text'&&r.encoding!=='base64')text=r.content}
  catch(e){error='Не удаётся открыть файл: '+(e.message||'')}
  paint()};

let chEl,chMode='session',chList;
O.changesInit=root=>{
  chList=h('div',{style:{flex:1,overflow:'auto',padding:'6px 8px'}});
  const seg=h('div',{class:'seg',style:{margin:'8px 10px'}},h('button',{class:'on',onclick:e=>{chMode='session';mark(e.target);O.refreshChanges()}},'Эта сессия'),h('button',{onclick:e=>{chMode='git';mark(e.target);O.refreshChanges()}},'Статус Git'));
  const mark=b=>{seg.querySelectorAll('button').forEach(x=>x.classList.toggle('on',x===b))};
  root.append(seg,chList);
  bus.on('diff',sid=>{if(sid===S.sid)O.refreshChanges(true)});bus.on('open',()=>O.refreshChanges(true));bus.on('files',O.debounce(()=>O.refreshChanges(false),800));
  const again=O.debounce(sid=>{if(sid===S.sid&&chMode==='session')O.refreshChanges(true)},600);
  bus.on('msg',again);bus.on('part',again)};
function sessionDiffs(){
  const whole=S.diffs[S.sid]||[];if(whole.length)return whole;
  const msgs=S.sid?O.visibleMsgs(S.sid):[],by=new Map();
  for(const m of msgs)for(const f of((m.info.summary&&m.info.summary.diffs)||[])){
    const was=by.get(f.file);
    by.set(f.file,was?{file:f.file,additions:(was.additions||0)+(f.additions||0),deletions:(was.deletions||0)+(f.deletions||0),patch:[was.patch,f.patch].filter(Boolean).join('\n')}:f);
  }
  if(by.size)return[...by.values()];
  return O.toolDiffs?O.toolDiffs(msgs):[];
}
O.changesCount=()=>sessionDiffs().length;
let changeId=0;
O.refreshChanges=async local=>{const id=++changeId;chList.textContent='';
  if(chMode==='session'){const d=sessionDiffs();
    if(!d.length)chList.append(h('div',{class:'mut',style:{padding:'24px',textAlign:'center'}},'В этой сессии пока нет изменений'));
    d.forEach(f=>chList.append(h('button',{class:'li',onclick:()=>showDiff(f)},O.fileIcon(O.basename(f.file)),h('div',{class:'t'},h('b',null,O.basename(f.file)),h('span',null,O.dirname(f.file)==='.'?'':O.dirname(f.file))),
      h('span',{class:'s ok'},'+'+(f.additions||0)),h('span',{class:'s err'},'-'+(f.deletions||0)))))}
  else{let st=[];try{st=await api('GET','/file/status')}catch(e){
      if(id===changeId)chList.append(h('div',{class:'mut'},'Не удалось получить статус Git: '+e.message));return}
    if(id!==changeId)return;
    if(!st.length)chList.append(h('div',{class:'mut',style:{padding:'24px',textAlign:'center'}},'Рабочее дерево чистое'));
    st.forEach(f=>chList.append(h('button',{class:'li',onclick:()=>showGit(f)},O.fileIcon(O.basename(f.path)),h('div',{class:'t'},h('b',null,O.basename(f.path)),h('span',null,f.status+'  '+O.dirname(f.path))),
      h('span',{class:'s ok'},'+'+(f.added||0)),h('span',{class:'s err'},'-'+(f.removed||0)))))}
  O.updateBadges&&O.updateBadges()};
function showDiff(f){const b=h('div');
  if(typeof f.before==='string'||typeof f.after==='string')b.append(O.diffEl(O.diffOps(f.before||'',f.after||''),3));
  else if(typeof f.diff==='string'||typeof f.patch==='string')b.append(O.unifiedEl(f.diff||f.patch));
  else b.append(h('div',{class:'mut'},'Diff недоступен'));
  O.sheet(f.file,b,{full:true})}
async function showGit(f){const b=h('div',null,h('div',{class:'mut'},'Загрузка...'));O.sheet(f.path,b,{full:true});
  try{const r=await api('GET','/file/content?path='+encodeURIComponent(f.path));b.textContent='';
    if(typeof r.diff==='string'&&r.diff)b.append(O.unifiedEl(r.diff));
    else if(r.patch&&r.patch.hunks)b.append(O.unifiedEl(r.patch.hunks.map(x=>'@@ -'+x.oldStart+','+x.oldLines+' +'+x.newStart+','+x.newLines+' @@\n'+x.lines.join('\n')).join('\n')));
    else b.append(O.codeView(r.content||'',f.path))}catch(e){b.textContent=e.message}}
})();
