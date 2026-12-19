// Лента новостей: вкладка «Лента» с карточками постов. Плюсик в шапке ленты
// (только у администратора) открывает форму: фото, заголовок, полный текст.
// Публикации хранятся локально на телефоне (localStorage, ключ ocm.news).
(function(){
const O=window.OCM,h=O.h;
let listEl=null,headEl=null,plusBtn=null,emptyShown=false;

O.isAdmin=()=>!!O.store.get('admin',false);

// Профиль пользователя: ник и аватар задаёт админка, по умолчанию — гость.
O.profile=()=>{
  const p=O.store.get('profile',null)||{};
  const st=(O.native&&O.native.state)?O.native.state():{};
  return{
    name:p.name||st.name||O.tr('Guest','Гость'),
    avatar:p.avatar||'',
    admin:O.isAdmin()
  };
};

// Сжатие картинки с телефона до разумных размеров (dataURI jpeg).
O.compressImage=(file,maxSide,quality)=>new Promise((res,rej)=>{
  try{
    const fr=new FileReader();
    fr.onerror=()=>rej(new Error('read'));
    fr.onload=()=>{
      const img=new Image();
      img.onerror=()=>rej(new Error('decode'));
      img.onload=()=>{
        const s=Math.min(1,(maxSide||1280)/Math.max(img.width||1,img.height||1));
        const c=document.createElement('canvas');
        c.width=Math.max(1,Math.round(img.width*s));
        c.height=Math.max(1,Math.round(img.height*s));
        c.getContext('2d').drawImage(img,0,0,c.width,c.height);
        res(c.toDataURL('image/jpeg',quality||0.82));
      };
      img.src=fr.result;
    };
    fr.readAsDataURL(file);
  }catch(e){rej(e)}
});

const NEWS_KEY='news';
const MAX_POSTS=50;
const MAX_BYTES=3.6*1024*1024; // держимся под лимитом localStorage

function load(){return O.store.get(NEWS_KEY,[])}
function save(list){
  let out=list.slice(0,MAX_POSTS);
  while(out.length&&JSON.stringify(out).length>MAX_BYTES)out.pop();
  O.store.set(NEWS_KEY,out);
}

function postCard(p){
  const prof=O.profile();
  const card=h('div',{class:'news-card','data-id':p.id});
  if(p.img)card.append(h('img',{class:'news-cover',src:p.img,alt:'',loading:'lazy'}));
  const meta=h('div',{class:'news-meta'});
  const ava=h('span',{class:'news-ava'});
  if(p.author&&p.author.avatar)ava.append(h('img',{src:p.author.avatar,alt:'',style:{width:'100%',height:'100%',borderRadius:'50%',objectFit:'cover'}}));
  else ava.append(O.icon('user'));
  meta.append(ava,h('span',null,(p.author&&p.author.name)||'Лира'),h('span',null,'·'),h('span',null,O.ago(p.ts)));
  card.append(h('div',{class:'news-body'},
    h('h3',{class:'news-title-post'},p.title||O.tr('Untitled','Без заголовка')),
    h('div',{class:'news-text'},p.text||''),
    meta));
  if(O.isAdmin()){
    let pressT=null,long=false;
    const openMenu=()=>{if(!O.isAdmin())return;
      O.actions(O.tr('Post','Пост'),[
        {icon:'trash',label:O.tr('Delete post','Удалить пост'),danger:true,sub:O.tr('Removes it from the feed','Карточка исчезнет из ленты'),fn:async()=>{
          if(await O.confirm(O.tr('Delete post?','Удалить пост?'),p.title||'',O.tr('Delete','Удалить'),true)){
            save(load().filter(x=>x.id!==p.id));O.refreshNews();O.toast(O.tr('Post deleted','Пост удалён'),1800);
          }}}])};
    card.addEventListener('contextmenu',e=>{e.preventDefault();openMenu()});
    card.addEventListener('pointerdown',()=>{long=false;pressT=setTimeout(()=>{long=true;openMenu()},550)});
    card.addEventListener('pointerup',()=>clearTimeout(pressT));
    card.addEventListener('pointercancel',()=>clearTimeout(pressT));
  }
  return card;
}

function render(){
  if(!listEl)return;
  listEl.textContent='';
  const posts=load();
  if(!posts.length){
    listEl.append(h('div',{class:'news-empty'},
      h('b',null,O.tr('No news yet','Пока новостей нет')),
      O.tr('Project updates will appear here.','Здесь появятся новости проекта — обновления, релизы и анонсы.')));
    return;
  }
  const fr=document.createDocumentFragment();
  posts.forEach(p=>fr.append(postCard(p)));
  listEl.append(fr);
}

function openComposer(){
  let img=null;
  const title=h('input',{type:'text',maxlength:'80',placeholder:O.tr('Headline','Заголовок')});
  const text=h('textarea',{maxlength:'4000',placeholder:O.tr('Full text of the post','Полный текст поста')});
  const pick=h('button',{class:'news-pick',type:'button'},O.icon('image'),h('span',null,O.tr('Attach a photo','Прикрепить фото')));
  const file=h('input',{type:'file',accept:'image/*',class:'hide'});
  const preview=()=>{pick.textContent='';pick.append(O.icon('image'));
    if(img){pick.append(h('img',{src:img,alt:''}),h('span',null,O.tr('Tap to replace','Нажмите, чтобы заменить')))}
    else pick.append(h('span',null,O.tr('Attach a photo','Прикрепить фото')))};
  preview();
  pick.onclick=()=>file.click();
  file.onchange=async()=>{
    const f=file.files&&file.files[0];if(!f)return;
    try{img=await O.compressImage(f,1280,0.82);preview()}catch(e){O.toast(O.tr('Could not read the image','Не удалось прочитать изображение'))}
  };
  const pub=h('button',{class:'btn pri wide',onclick:()=>{
    const t=title.value.trim(),x=text.value.trim();
    if(!t&&!x){O.toast(O.tr('Add a headline or text','Добавьте заголовок или текст'));return}
    const prof=O.profile();
    const post={id:'n'+Date.now().toString(36)+Math.random().toString(36).slice(2,6),ts:Date.now(),title:t,text:x,img:img||'',author:{name:prof.name,avatar:prof.avatar}};
    save([post,...load()]);
    O.playSfx('post');
    sheet.close();
    O.refreshNews();
    O.toast(O.tr('Published','Опубликовано'),1800);
  }},O.tr('Publish','Опубликовать'));
  const sheet=O.sheet(O.tr('New post','Новый пост'),h('div',{class:'news-form'},pick,file,title,text,pub),{full:false});
}

O.refreshNews=()=>{render()};

O.newsInit=pane=>{
  headEl=h('div',{class:'news-head'},
    h('h2',{class:'news-title'},O.tr('Feed','Лента')),
    h('span',{class:'grow'}));
  plusBtn=h('button',{class:'news-plus','aria-label':O.tr('New post','Новый пост'),title:O.tr('New post','Новый пост'),onclick:openComposer},O.icon('plus'));
  headEl.append(plusBtn);
  listEl=h('div',{class:'news-list'});
  pane.append(headEl,listEl);
  render();
  // Плюсик виден только администратору; обновляем при открытии вкладки.
  const sync=()=>{plusBtn.style.display=O.isAdmin()?'inline-grid':'none'};
  sync();
  const mo=new MutationObserver(()=>{sync();if(pane.classList.contains('show'))render()});
  mo.observe(pane,{attributes:true,attributeFilter:['class']});
  if(O.bus&&O.bus.on)O.bus.on('profile',sync);
};
})();
