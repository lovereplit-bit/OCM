(()=>{
const O=window.OCM,h=O.h,S=O.S;
const T=(en,ru)=>O.tr(en,ru);
const desktop=window.LiryDesktop;
const projectsDir=desktop?desktop.projects:'/root/projects';
const KINDS=[
  ['empty','folder',()=>T('Empty project','Пустой проект'),''],
  ['site','globe',()=>T('Website','Сайт'),'Сделай сайт: '],
  ['app','phone',()=>T('Android app','Приложение Android'),'Сделай приложение для Android: '],
  ['bot','chat',()=>T('Telegram bot','Telegram-бот'),'Сделай Telegram-бота: '],
  ['game','cpu',()=>T('3D game','3D-игра'),'Сделай игру: ',true],
  ['map','branch',()=>T('Mapping','Карта'),'Сделай карту: ',true]
];
const slug=v=>String(v||'').trim().replace(/[^A-Za-zА-Яа-яЁё0-9 _-]+/g,'').replace(/\s+/g,'-').slice(0,40);

async function create(kind,sheet){
  const [,, title, starter, studio]=kind;
  const raw=await O.ask(title(),T('Project name','Название проекта'));
  if(raw==null)return;
  const name=slug(raw);
  if(!/[A-Za-zА-Яа-яЁё0-9]/.test(name)){O.toast(T('The name needs letters or digits','В названии нужны буквы или цифры'));return}
  const dir=O.joinPath(projectsDir,name);
  const existing=O.native.ls(projectsDir).items||[];
  if(existing.some(x=>desktop?.platform==='win32'?x.name.toLowerCase()===name.toLowerCase():x.name===name)){
    O.toast(T('This name is already in use','Проект с таким именем уже существует'));return;
  }
  const created=O.native.fs('mkdir',dir);
  if(!created.ok){O.toast(created.err||T('Cannot create project','Не удалось создать проект'));return}
  sheet.close();
  try{
    await O.setDir(dir);
    if(S.dir!==dir)return;
    await O.newSession();
    if(S.dir!==dir)return;
    if(studio&&(S.agents||[]).some(a=>a.name==='liry-studio')){
      O.setAgent('liry-studio');
      const n=O.store.get('teamSize',8);
      O.insertText(starter+'\n\n'+T('Team limit: ','Лимит задач для агентов: ')+n);
    }else{
      if((S.agents||[]).some(a=>a.name==='build'))O.setAgent('build');
      if(starter)O.insertText(starter);
    }
    O.setTab('chat');
  }catch(e){O.toast(e.message,4000)}
}

async function installBlender(){
  const ok=await O.confirm('Blender',T('Blender and its libraries will be downloaded from the official Ubuntu servers: a few hundred MB. Better on Wi‑Fi. It runs without a GPU, so rendering is slow. Download now?',
    'Blender и его библиотеки скачаются с официальных серверов Ubuntu: несколько сотен МБ. Лучше по Wi‑Fi. Он работает без видеоускорения, поэтому рендер медленный. Скачать сейчас?'),T('Download','Скачать'));
  if(!ok)return false;
  if(!S.model){O.toast(T('Choose a model first','Сначала выберите модель'));return false}
  const command='export DEBIAN_FRONTEND=noninteractive; dpkg --configure -a; apt-get update && apt-get install -y --no-install-recommends blender python3-numpy && blender --version';
  try{
    await O.newSession();O.setTab('chat');
    O.toast(T('Downloading Blender. Progress is shown in the chat.','Скачиваю Blender. Ход установки виден в чате.'),5000);
    await O.api('POST','/session/'+S.sid+'/shell',{agent:'build',model:S.model,command},{timeout:3600000});
  }catch(e){O.toast(e.message,5000)}
  return true;
}

O.openProjects=()=>{
  let sheet;
  const recent=O.store.get('recent',[]),seen=new Set(),rows=[];
  const add=p=>{if(!p||seen.has(p)||desktop&&(p==='/'||p==='/root'||!window.LiryNative.sync('stat',[p])?.dir))return;seen.add(p);
    rows.push(O.listRow(O.fileIcon(O.basename(p)||'/',true),O.basename(p)||'/',p,p===S.dir?O.icon('check','ok'):null,()=>{sheet.close();O.setTab('chat');O.setDir(p)}))};
  add(S.dir);recent.forEach(add);(S.projects||[]).forEach(x=>add(x.worktree));
  try{const r=O.native.ls(projectsDir);(r.items||[]).filter(x=>x.dir).forEach(x=>add(O.joinPath(projectsDir,x.name)))}catch(e){}
  add(desktop?projectsDir:'/root');

  const tiles=h('div',{class:'pj-grid'},KINDS.map(k=>h('button',{class:'pj-tile',onclick:()=>create(k,sheet)},O.icon(k[1]),h('b',null,k[2]()))));
  const size=O.store.get('teamSize',8),out=h('b',null,String(size));
  const range=h('input',{type:'range',min:'1',max:'100',step:'1',value:String(size),oninput:e=>{out.textContent=e.target.value;O.store.set('teamSize',+e.target.value)}});
  const studio=h('div',{class:'pj-card'},
    h('div',{class:'pj-head'},h('b',null,T('Agent studio','Студия агентов')),h('span',null,T('Tasks: ','Задач: '),out)),
    h('p',{class:'mut s'},T('For games and maps: Liry splits the work between agents for models, placement, physics, code and testing. Up to 4 run at once, the rest wait in line.',
      'Для игр и карт: части работы раздаются нескольким агентам, до 4 одновременно.')),
    range,
    window.LiryDesktop?h('button',{class:'btn wide',onclick:()=>O.openUrl('https://www.blender.org/download/')},O.icon('download'),T('Get Blender','Скачать Blender')):h('button',{class:'btn wide',onclick:async()=>{if(await installBlender())sheet.close()}},O.icon('download'),T('Download Blender','Скачать Blender')));

  sheet=O.sheet(T('Projects','Проекты'),h('div',{class:'pj'},
    h('div',{class:'pj-label'},T('New project','Новый проект')),tiles,studio,
    h('div',{class:'pj-label'},T('My projects','Мои проекты')),h('div',null,rows),
    h('button',{class:'btn wide',onclick:()=>{sheet.close();if(desktop)O.desktop.pickFolder();else O.browseDir(S.dir,p=>O.setDir(p))}},O.icon('folder'),T('Open folder','Открыть папку'))));
};
})();
