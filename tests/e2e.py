# End-to-end checks of the redesigned UI (liquid glass shell, feed, admin,
# messenger chat, voice screen) in headless Chromium against the fake server.
# Needs: python3 + playwright (pip install playwright && playwright install chromium).
import subprocess, time, sys, json, os
UITEST_DIR=os.environ.get('UITEST_DIR','/tmp/uitest')
from playwright.sync_api import sync_playwright
srv=subprocess.Popen([sys.executable,'-m','http.server','8765','--directory',UITEST_DIR],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
time.sleep(0.8)
mock=open(os.path.join(os.path.dirname(os.path.abspath(__file__)),'mock.js')).read()
res=[];errs=[]
def chk(n,c):
    res.append((n,bool(c)));print(('PASS ' if c else 'FAIL ')+n)
def close_sheets(pg):
    pg.evaluate("()=>{[...document.querySelectorAll('.sh-root')].forEach(x=>x.remove())}")
try:
  with sync_playwright() as p:
    b=p.chromium.launch(args=["--no-sandbox"],executable_path=os.environ.get("CHROME_PATH") or None)
    ctx=b.new_context(viewport={"width":390,"height":780},device_scale_factor=2,has_touch=True,is_mobile=True)
    pg=ctx.new_page()
    pg.on('pageerror',lambda e:errs.append('pageerror: '+str(e)))
    pg.on('response', lambda r: print('HTTP',r.status,r.url[:180]) if r.status>=400 else None)
    pg.on('console',lambda m:errs.append('console.'+str(m.location)+m.type+': '+m.text) if m.type=='error' else None)
    pg.add_init_script(mock)
    pg.add_init_script("localStorage.setItem('ocm.desktopSeen','true')")
    pg.add_init_script("localStorage.setItem('ocm.nickAsked','true');localStorage.setItem('ocm.aiCheck','false')")
    pg.goto('http://127.0.0.1:8765/index.html')
    pg.wait_for_selector('#top .top-menu-btn',timeout=8000)
    pg.wait_for_timeout(700)

    # 1. Shell: header, glass bottom navigation with 5 tabs, panes
    chk('header menu button',pg.query_selector('#top .top-menu-btn') is not None)
    tabs=pg.query_selector_all('.glass-tabs > .glass-tab')
    chk('bottom nav has 5 glass tabs',len(tabs)==5)
    chk('liry avatar mounted in header slot',pg.query_selector('.liry-slot .liry') is not None)
    chk('liry pill with name/status',pg.query_selector('.liry-slot .liry-pill .liry-name') is not None)
    chk('header voice + more pill',pg.query_selector('#top .top-right-pill .pill-ibtn') is not None)
    chk('no tokens badge in header',pg.query_selector('#top .top-tokens-btn') is None)
    chk('chat pane visible by default',pg.query_selector('#pane-chat.show') is not None)
    chk('messenger composer present',pg.query_selector('#composer .cbox textarea') is not None)
    chk('empty state shown',pg.query_selector('#msgs .empty') is not None)
    pg.screenshot(path=os.environ.get('SHOTS','/tmp')+'/s1_empty.png')

    # 2. Messenger chat: send a prompt, assistant streams a reply
    pg.fill('#composer .cbox textarea','refactor main.py')
    pg.click('#send')
    pg.wait_for_selector('.msg.assistant .part.p-text',timeout=6000)
    pg.wait_for_timeout(900)  # поток событий: тулзы/разрешение приходят пачкой чуть позже
    sent=[c for c in pg.evaluate("__srv.calls") if c['p'].endswith('prompt_async')]
    chk('prompt_async posted',len(sent)==1)
    body=sent[0]['body'] if sent else {}
    chk('prompt has messageID msg_',str(body.get('messageID','')).startswith('msg_'))
    chk('prompt has model object',body.get('model',{}).get('modelID')=='big-pickle')
    chk('prompt agent build',body.get('agent')=='build')
    chk('directory param added',all('directory=' in c['q'] for c in pg.evaluate("__srv.calls") if c['p']=='/session' and c['method']=='GET'))
    chk('single user bubble (optimistic replaced)',pg.locator('.msg.user').count()==1)
    chk('user text',pg.inner_text('.msg.user .m-body').strip()=='refactor main.py')
    txt=pg.inner_text('.msg.assistant .part.p-text')
    chk('streamed text with delta','Hello' in txt and 'world' in txt)
    chk('reasoning shown',pg.locator('.msg.assistant .part.think .stp').count()>=1 and pg.locator('.msg.assistant .part.think .stp').first.is_visible())
    chk('commands are shown as compact rows',pg.locator('.msg.assistant .stp-w:not(.think) .stp').count()>=1)
    chk('rows are collapsed by default',pg.locator('.msg.assistant .stp-body:visible').count()==0)
    chk('gray status line under the answer',pg.locator('.msg.assistant .st-line').count()>=1)
    pg.locator('.msg.assistant .part.think .stp').first.click()
    chk('thought opens on tap',pg.locator('.msg.assistant .part.think .stp-md').first.is_visible())
    pg.locator('.msg.assistant .part.think .stp').first.click()
    chk('one status line for the whole answer',pg.locator('.msg.assistant .st-line').count()==1)
    chk('permission card patterns','rm -rf build' in pg.inner_text('#dock'))
    pg.click('text=Разрешить раз')
    pg.wait_for_timeout(400)
    chk('permission dock cleared, composer back',pg.locator('#dock .hud-dock-card').count()==0)
    user_bg=pg.eval_on_selector('#msgs .msg.user .m-body','el=>getComputedStyle(el).backgroundColor')
    chk('user bubble styled (messenger)',user_bg not in ('rgba(0, 0, 0, 0)','transparent'))
    pg.wait_for_timeout(400)
    pg.screenshot(path=os.environ.get('SHOTS','/tmp')+'/s2_chat.png')

    # 3. Feed: second tab opens the news pane; plus is hidden for non-admin
    pg.evaluate("OCM.setTab('news')")
    pg.wait_for_timeout(350)
    chk('news pane opens',pg.query_selector('#pane-news.show') is not None)
    chk('feed title rendered',pg.query_selector('#pane-news .news-title') is not None)
    chk('plus hidden for non-admin',pg.eval_on_selector('.news-plus','el=>getComputedStyle(el).display==="none"'))

    # 4. Admin: 5 taps on the profile card in the drawer unlock the panel
    pg.evaluate("OCM.openSessions()")
    pg.wait_for_selector('.sh-root.on .lcd-prof',timeout=4000)
    row=pg.query_selector('.sh-root.on .lcd-prof')
    for _ in range(5):
        pg.evaluate("el=>el.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))",row)
        pg.wait_for_timeout(70)
    def answer(v):
        pg.wait_for_timeout(450)
        pg.locator('.sh-root').last.locator('input').fill(v)
        pg.locator('.sh-root').last.locator('.btn.pri').click()
    answer('https://hub.test'); answer('wrong-key'); pg.wait_for_timeout(700)
    chk('wrong admin key is refused',pg.evaluate('!OCM.isAdmin()') and 'Неверный ключ' in pg.inner_text('#toast'))
    for _ in range(5):
        pg.evaluate("el=>el.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))",row)
        pg.wait_for_timeout(70)
    answer('https://hub.test'); answer('adm'); pg.wait_for_timeout(900)
    titles=pg.evaluate("()=>[...document.querySelectorAll('.sh-root')].map(x=>x.textContent).join('|')")
    chk('admin panel opens with the right key','Админ-панель' in titles and pg.evaluate('OCM.isAdmin()'))
    pg.evaluate('OCM.store.set("admin",true);OCM.store.set("adminKeyOk",false)')
    chk('old flag without a key is not admin',pg.evaluate('!OCM.isAdmin()'))
    pg.evaluate('OCM.store.set("adminKeyOk",true)')
    pg.evaluate('OCM.store.set("news_cfg",{url:"",token:""})')   # дальше лента локальная
    close_sheets(pg);pg.wait_for_timeout(250)
    chk('plus visible for admin',pg.eval_on_selector('.news-plus','el=>getComputedStyle(el).display!=="none"'))

    # 5. Create a post: title + text, publish
    pg.evaluate("document.querySelector('.news-plus')&&document.querySelector('.news-plus').click()")
    pg.wait_for_selector('.news-form input[type=text]',timeout=3000)
    pg.fill('.news-form input[type=text]','Релиз сборки 86')
    pg.fill('.news-form textarea','Собрали новый билд с жидким стеклом и голосом Светланы.')
    pg.evaluate("()=>{const b=[...document.querySelectorAll('.sh-root .btn.pri')].find(x=>/Опубликовать|Publish/.test(x.textContent));if(b)b.click()}")
    pg.wait_for_timeout(500)
    cards=pg.query_selector_all('#pane-news .news-card')
    chk('post appears in the feed',len(cards)==1)
    pbody=pg.inner_text('#pane-news .news-card') if cards else ''
    chk('post title and text rendered','Релиз сборки 86' in pbody and 'жидким стеклом' in pbody)

    # 6. Drawer: profile chip and feed item
    close_sheets(pg)
    # солнце/луна в меню переключает тему, а не открывает настройки
    pg.evaluate("document.querySelectorAll('.sh-root').forEach(x=>x.remove());OCM.openSessions()"); pg.wait_for_timeout(300)
    t0=pg.evaluate("document.documentElement.dataset.theme"); pg.locator('.lcd-theme').last.click(); pg.wait_for_timeout(200)
    chk('theme button switches theme',pg.evaluate("document.documentElement.dataset.theme")!=t0)
    chk('theme button keeps the menu open',pg.locator('.lcd-theme').count()>0)
    pg.locator('.lcd-theme').last.click(); pg.wait_for_timeout(200)
    pg.evaluate("document.querySelectorAll('.sh-root').forEach(x=>x.remove());document.querySelector('#app').classList.remove('pushed')")
    pg.evaluate("OCM.openSessions()")
    pg.wait_for_selector('.sh-root.on .lcd-it',timeout=4000)
    chk('drawer lists chats grouped by day',pg.locator('.sh-root.on .lcd-dl').count()>=1)
    chk('drawer has search and new-chat button',pg.query_selector('.sh-root.on .lcd-q') is not None and pg.query_selector('.sh-root.on .lcd-plus') is not None)
    chk('drawer has profile chip',pg.query_selector('.sh-root .lcd-prof') is not None)
    close_sheets(pg)

    # 7. Voice screen opens over the app
    pg.evaluate("OCM.openVoiceChat&&OCM.openVoiceChat()")
    pg.wait_for_timeout(800)
    chk('voice chat overlay opens',pg.query_selector('.vc.open') is not None)
    pg.screenshot(path=os.environ.get('SHOTS','/tmp')+'/s6_voice.png')
    pg.evaluate("()=>{const b=document.querySelector('.vc .vc-end');if(b)b.click()}")
    pg.wait_for_timeout(500)
    chk('voice chat closes cleanly',pg.query_selector('.vc.open') is None)

    # 8. Slash menu and @ mentions still work
    pg.evaluate("OCM.setTab('chat')")
    pg.wait_for_timeout(250)
    pg.fill('#composer .cbox textarea','/')
    pg.dispatch_event('#composer .cbox textarea','input')
    pg.wait_for_selector('#pop .it',timeout=3000)
    chk('slash menu lists builtins+server cmd',pg.locator('#pop .it').count()>10 and 'review' in pg.inner_text('#pop'))
    pg.fill('#composer .cbox textarea','look at @ma')
    pg.dispatch_event('#composer .cbox textarea','input')
    pg.wait_for_selector('#pop .it:has-text("main.py")',timeout=3000)
    chk('@ menu has files','main.py' in pg.inner_text('#pop'))
    pg.click('#pop .it:has-text("main.py")')
    chk('mention inserted',pg.input_value('#composer .cbox textarea').startswith('look at @main.py'))

    # 9. Files / terminal / changes panes via the new navigation
    pg.evaluate("OCM.setTab('files')")
    pg.wait_for_selector('.tn',timeout=4000)
    chk('file tree rows',pg.locator('.tn').count()==3)
    pg.evaluate("OCM.setTab('term')")
    pg.wait_for_selector('#agentlog .cmd',timeout=4000)
    chk('agent log shows bash command','ls -la' in pg.inner_text('#agentlog'))
    pg.evaluate("OCM.setTab('changes')")
    pg.wait_for_selector('#pane-side .li',timeout=4000)
    chk('changes list','main.py' in pg.inner_text('#pane-side'))

    # 10. Model sheet still lists and selects models
    pg.evaluate("OCM.setTab('chat');OCM.openModels()")
    pg.wait_for_timeout(900)
    chk('model list','Big Pickle' in pg.inner_text('.sh-root'))
    # 9b. Много шагов одного ответа: строка действия одна, просмотренное фото не попадает в чат
    pg.evaluate("""()=>{const sid=OCM.S.sid,P=p=>__push({type:'message.part.updated',properties:{part:Object.assign({sessionID:sid},p)}});
      const M=(id,extra)=>__push({type:'message.updated',properties:{info:Object.assign({id,sessionID:sid,role:'assistant',time:{created:Date.now()}},extra||{})}});
      for(let i=1;i<=6;i++){const id='msg_zz'+i;M(id,{time:{created:Date.now(),completed:Date.now()}});
        P({id:'prt_zz'+i,messageID:id,type:'tool',tool:'bash',state:{status:'completed',input:{command:'echo '+i},output:String(i)}})}
      M('msg_zz7',{time:{created:Date.now(),completed:Date.now()}});
      P({id:'prt_zz7',messageID:'msg_zz7',type:'tool',tool:'read',state:{status:'completed',input:{filePath:'/root/shot.png'},output:'Image read successfully',
        attachments:[{type:'file',mime:'image/png',url:'data:image/png;base64,iVBORw0KGgo=',filename:'shot.png'}]}});
      __push({type:'session.status',properties:{sessionID:sid,status:{type:'idle'}}});}""")
    pg.evaluate("OCM.setTab('chat')"); pg.wait_for_timeout(900)
    turn=pg.evaluate("""()=>{const a=[...document.querySelectorAll('#msgs .msg')];let k=a.length-1;const t=[];while(k>=0&&a[k].classList.contains('assistant'))t.push(a[k--]);
      return {lines:t.reduce((n,e)=>n+e.querySelectorAll('.st-line').length,0),imgs:t.reduce((n,e)=>n+e.querySelectorAll('img,.ocm-media-card').length,0),
        text:(t[0].querySelector('.st-line')||{}).textContent||'',hidden:t.filter(e=>e.classList.contains('msg-empty')).length}}""")
    chk('seven steps give one action line',turn['lines']==1)
    chk('viewed photo is not attached to chat',turn['imgs']==0)
    chk('line says the photo was viewed','росмотрела фото' in turn['text'])
    chk('each command step has its own row',pg.locator('#msgs .msg.assistant .stp-w .stp').count()>=7)
    pg.evaluate("OCM.S.opts.steps=false;OCM.bus.emit('open')"); pg.wait_for_timeout(500)
    chk('with rows off empty steps take no space',pg.evaluate("[...document.querySelectorAll('#msgs .msg.assistant.msg-empty')].length")>=5)
    pg.evaluate("OCM.S.opts.steps=true;OCM.bus.emit('open')"); pg.wait_for_timeout(500)

    # 9c. Прокрутка вверх во время работы агента с первого раза: новые кусочки ответа не тянут вниз
    pg.evaluate("""()=>{__push({type:'session.status',properties:{sessionID:OCM.S.sid,status:{type:'busy'}}});
      const long=Array.from({length:60},(_,i)=>'строка '+i).join('\\n\\n');
      __push({type:'message.part.updated',properties:{part:{id:'prt_long',sessionID:OCM.S.sid,messageID:'msg_zz7',type:'text',text:long}}});}""")
    pg.wait_for_timeout(700)
    before=pg.evaluate("()=>{const m=document.querySelector('#msgs');m.scrollTop=m.scrollHeight;return m.scrollTop}")
    pg.wait_for_timeout(200)
    pg.evaluate("()=>{const m=document.querySelector('#msgs');m.scrollTop-=60}")  # чуть-чуть вверх, меньше старого порога 140px
    pg.wait_for_timeout(150)
    for i in range(4):
      pg.evaluate("i=>__push({type:'message.part.updated',properties:{part:{id:'prt_more'+i,sessionID:OCM.S.sid,messageID:'msg_zz7',type:'text',text:'ещё '+i}}})",i)
      pg.wait_for_timeout(200)
    after=pg.evaluate("document.querySelector('#msgs').scrollTop")
    chk('small scroll up is not undone by new output',before>100 and abs(after-(before-60))<4)
    pg.evaluate("__push({type:'session.status',properties:{sessionID:OCM.S.sid,status:{type:'idle'}}})")

    # 10b. Подписку Go не продаём и не показываем, входа в аккаунт нет; бесплатные модели Zen остаются
    pg.evaluate("OCM.store.set('onlyFreeModels',false)")
    close_sheets(pg); pg.evaluate("OCM.openModels()"); pg.wait_for_timeout(900)
    txt=pg.locator('.sh-root').last.inner_text()
    chk('no Go models or upsell in the picker','Оформить Go' not in txt and 'OPENCODE GO' not in txt and pg.locator('.model-row-locked,.go-card').count()==0)
    chk('Zen free models stay','Big Pickle' in txt)
    close_sheets(pg); pg.evaluate("OCM.openConnect()"); pg.wait_for_timeout(900)
    txt=pg.locator('.sh-root').last.inner_text()
    chk('connect screen has no account login','Google / GitHub' not in txt and 'OpenCode Go' not in txt)
    chk('account screen is gone',pg.evaluate("!OCM.openAccount&&!OCM.openGoUpsell"))
    pg.evaluate("OCM.store.set('onlyFreeModels',true)")
    close_sheets(pg)

    # чат: теги Лири, схемы, реакции и меню сообщения (заглушка marked экранирует HTML, поэтому проверяем части по отдельности)
    r=pg.evaluate("""()=>{const t=OCM.chatPre('[react:❤️] [e:happy] [icon:list] Итог\\n[choices: Да | Нет]\\n```txt\\n[e:happy]\\n```');
      const v=OCM.chatViz('viz',JSON.stringify({type:'flow',steps:[{title:'<img src=x>'}]}));
      return {emo:t.split('lc-emo').length-1,choices:t.includes('lc-choices'),icon:t.includes('data-ic="list"'),react:t.includes('react:'),code:t.includes('```txt\\n[e:happy]\\n```'),inj:v.querySelectorAll('img').length}}""")
    chk('chat tags work outside code and diagrams stay safe',r=={'emo':1,'choices':True,'icon':True,'react':False,'code':True,'inj':0})
    pg.evaluate("OCM.setTab('chat')"); pg.wait_for_timeout(300)
    n=pg.locator('#msgs .msg').count()
    if n:
        pg.locator('#msgs .msg.user').first.dispatch_event('click'); pg.wait_for_timeout(250)
        chk('message menu opens with reactions',pg.locator('.mm .mm-r').count()>=6 and pg.locator('.mm .mm-it').count()>=5)
        pg.locator('.mm .mm-r').first.click(); pg.wait_for_timeout(250)
        chk('reaction is shown on the message',pg.locator('#msgs .m-react').count()>=1 and pg.locator('.mm').count()==0)

    # 11. LiquidGlass library initialized the bottom nav
    lg=pg.evaluate("()=>document.querySelectorAll('.glass-tabs lg-layer,canvas:not(#winter)').length===0&&!!document.querySelector('.glass-tab.active')")
    chk('bottom nav is plain CSS glass (no WebGL layers)',bool(lg))

    ch=pg.evaluate("""()=>{let bad=0,lens=new Set();for(let i=0;i<200;i++){const q=OCM._liryChain();lens.add(q.length);
      q.forEach((l,k)=>{if(!l.name.startsWith('liry/'))bad++;if(l.pose===null&&k===q.length-1)bad++;});if(!q.length)bad++;}return {bad,n:lens.size}}""")
    chk('Liry idle chains are well-formed and vary',ch['bad']==0 and ch['n']>=3)

    close_sheets(pg)
    pg.evaluate('OCM.openThemes()')
    pg.locator('.accent-swatch').nth(1).click()
    chk('accent reaches primary glass controls',pg.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--lc-pr')")=='#3262db')
    close_sheets(pg)
    pg.evaluate('OCM.openLocalModels()')
    chk('catalog starts without downloading',pg.locator('.lc-catalog').count()==1 and pg.evaluate('!window.__local'))
    pg.locator('.lc-choice button').last.click()
    chk('image model listed','Stable Diffusion' in pg.inner_text('.lc-catalog'))
    pg.locator('.lc-choice button').first.click()
    pg.locator('.lc-catalog').get_by_text('Qwen 2.5 Coder · 0.5B').click(); pg.wait_for_timeout(500)
    ft=pg.locator('.sh-root').last.inner_text()
    chk('files are filtered by size and README is ignored','model-q4_k_m' in ft and 'model-q8_0' not in ft and 'README' not in ft)
    pg.locator('.sh-root').last.get_by_text('model-q4_k_m').click(); pg.wait_for_timeout(400)
    pg.locator('.sh-root').last.get_by_text('Скачать',exact=True).click(); pg.wait_for_timeout(400)
    chk('download starts with a checksum-pinned id',pg.evaluate("window.__local||''")=='hf:Qwen/Qwen2.5-Coder-0.5B-Instruct-GGUF:model-q4_k_m.gguf:'+'a'*64)
    ev="d=>OCEvent('local_model',Object.assign({id:window.__local,state:'loading'},d))"
    pg.evaluate(ev,{'message':'Модель','done':50*1048576,'total':200*1048576}); pg.wait_for_timeout(700)
    pg.evaluate(ev,{'message':'Модель','done':120*1048576,'total':200*1048576}); pg.wait_for_timeout(300)
    card=pg.locator('.local-prog').last.inner_text()
    chk('download shows megabytes, percent and speed','120 МБ из 200 МБ' in card and '60%' in card and 'МБ/с' in card)
    pg.screenshot(path=os.environ.get('SHOTS','/tmp')+'/local_progress.png')
    chk('unfinished model is marked as such','загружается' in pg.locator('.lc-catalog').inner_text())
    pg.locator('.local-prog').last.get_by_text('Остановить',exact=True).click(); pg.wait_for_timeout(300)
    chk('stopped download can be resumed','не докачана' in pg.locator('.lc-catalog').inner_text())
    close_sheets(pg)
    pg.evaluate('OCM.openLocalModels()')
    pg.locator('.lc-catalog input[type=search]').fill('found'); pg.wait_for_timeout(1000)
    chk('Hugging Face search lists repositories','Found-Model-GGUF' in pg.inner_text('.lc-catalog'))
    close_sheets(pg)
    # добавление по ссылке: модель появляется в списке, скачивание только после согласия
    chk('model links are recognised',pg.evaluate("""()=>{const f=OCM.parseModelLink;return f('https://huggingface.co/author/name').repo==='author/name'
      &&f('huggingface.co/author/name/blob/main/a.gguf?x=1').file==='a.gguf'&&f('author/name/').repo==='author/name'&&!f('https://example.com/a/b')}"""))
    pg.evaluate("window.__local=null;OCM.store.set('local_models',[]);OCM.openLocalModels()"); pg.wait_for_timeout(400)
    pg.locator('.lm-link input').last.fill('https://huggingface.co/author/my-model'); pg.locator('.lm-link .btn').last.click(); pg.wait_for_timeout(900)
    chk('linked model is listed but not downloading','не скачана' in pg.locator('.lc-catalog').last.inner_text() and pg.evaluate('!window.__local'))
    pg.get_by_text('Отмена',exact=True).last.click(); pg.wait_for_timeout(300)
    chk('declining keeps it undownloaded',pg.evaluate('!window.__local'))
    pg.locator('.lm-link input').last.fill('https://huggingface.co/author/image-ckpt'); pg.locator('.lm-link .btn').last.click(); pg.wait_for_timeout(900)
    img=pg.evaluate("OCM.store.get('local_models').find(x=>x.kind==='image')")
    chk('safetensors image model is added without its VAE file',bool(img) and img['id'].startswith('sdhf:author/image-ckpt:art_v1.safetensors:'))
    pg.get_by_text('Отмена',exact=True).last.click(); pg.wait_for_timeout(300)
    close_sheets(pg)
    # офлайн: без сети включается скачанная модель
    pg.evaluate("window.__local=null;OCM.store.set('local_models',[{id:'hf:author/my-model:m.gguf:'+'a'.repeat(64),title:'m',mb:900,kind:'text',done:true}]);window.__offline=true;OCM.offlineCheck()")
    pg.wait_for_timeout(500)
    chk('offline starts the downloaded model',str(pg.evaluate('window.__local')).startswith('hf:author/my-model'))
    pg.evaluate("window.__offline=false;OCM.store.set('local_models',[])")
    chk('local agent is hidden from the agent list',pg.evaluate("OCM.primaryAgents().some(a=>a.name==='liry-local')") and (pg.evaluate("OCM.openAgents()") or True))
    pg.wait_for_timeout(400)
    chk('agent sheet does not show the phone agent','Liry-local' not in pg.locator('.sh-root').last.inner_text())
    close_sheets(pg)
    # кадры уже подогнаны под круг в самих файлах: стили не должны их сдвигать, а клип обязан быть на месте
    pg.wait_for_timeout(600)
    chk('avatar clip is shown without extra transforms',pg.evaluate("(()=>{const v=[...document.querySelectorAll('.liry-video')].filter(v=>v.offsetWidth);return v.length>0&&v.every(v=>getComputedStyle(v).transform==='none')&&v.some(v=>!!v.getAttribute('src'))})()"))
    chk('typing has no interface sounds',pg.evaluate("(()=>{let n=0;const old=OCM._sfxCtx;OCM._sfxCtx={state:'running',currentTime:0,createGain(){n++;throw new Error('sound')}};['send','tab','post','voice-stop','voice-close'].forEach(k=>OCM.playSfx(k));const quiet=n===0;OCM.playSfx('error');OCM._sfxCtx=old;return quiet&&n===1})()"))
    pg.evaluate('OCM.openVoiceSettings()')
    chk('Irina is selected by default',pg.evaluate('OCM.voiceName()')=='Ирина')
    close_sheets(pg)
    pg.evaluate('OCM.desktopTeaser()')
    pg.click('.desktop-teaser button')
    chk('desktop teaser dismisses',pg.evaluate('OCM.store.get("desktopSeen")'))
    pg.evaluate('document.querySelector("#msgs").append(OCM.imageGame())')
    chk('image game mounts',pg.locator('.lc-play canvas').count()==1)
    pg.evaluate('document.querySelector(".lc-play button").click()')
    chk('image game dismissed',pg.locator('.lc-play').count()==0)
    # ---- общий API (Liry Cloud) ----
    pg.evaluate('OCM.store.set("news_cfg",{url:"https://hub.test",token:"adm"});OCM.store.set("admin",false)')
    n=pg.evaluate('OCM.gateway.sync(true)')
    chk('shared models arrive for an ordinary user',n==1 and pg.evaluate('OCM.S.providers.some(p=>p.id==="liry-cloud")'))
    chk('provider is named Liry Cloud',pg.evaluate('OCM.provLabel("liry-cloud")')=='Liry Cloud')
    # предпросмотр чужих страниц изолирован от приложения
    pg.evaluate("OCM.openPreview('.')"); pg.wait_for_timeout(300)
    chk('full preview is sandboxed',pg.evaluate("(()=>{const s=document.querySelector('.web-preview-frame').getAttribute('sandbox')||'';return s.includes('allow-scripts')&&!s.includes('allow-same-origin')})()"))
    close_sheets(pg)
    pg.evaluate('OCM.openSettings()'); pg.wait_for_timeout(500)
    st=pg.locator('.sh-root').last.inner_text()
    chk('no shared-models entry for ordinary users','Общие модели' not in st and 'Общий API' not in st)
    close_sheets(pg)
    pg.evaluate('OCM.store.set("admin",true);OCM.store.set("adminKeyOk",true)')
    pg.evaluate('OCM.openSettings()'); pg.wait_for_timeout(500)
    chk('admin sees shared API entry','Общий API' in pg.locator('.sh-root').last.inner_text())
    pg.locator('.lcs-search').last.fill('голос'); pg.wait_for_timeout(200)
    t=pg.locator('.sh-root').last.inner_text()
    chk('settings search keeps only matching rows','Голос ответов' in t and 'Уведомления' not in t and 'Обновления' not in t)
    pg.locator('.lcs-search').last.fill('zzzz'); pg.wait_for_timeout(200)
    chk('settings search reports an empty result','Ничего не найдено' in pg.locator('.sh-root').last.inner_text())
    close_sheets(pg)
    pg.evaluate('OCM.openSharedApi()'); pg.wait_for_timeout(800)
    chk('admin screen lists providers','Groq' in pg.locator('.sh-root').last.inner_text() and 'Google Gemini' in pg.locator('.sh-root').last.inner_text())
    pg.locator('.sh-root').last.get_by_text('Groq').first.click(); pg.wait_for_timeout(500)
    pg.locator('.sh-root').last.locator('textarea').fill('gsk_aaaaaaaa1111\ngsk_bbbbbbbb2222')
    pg.locator('.sh-root').last.get_by_text('Добавить ключи').click(); pg.wait_for_timeout(700)
    t=pg.locator('.sh-root').last.inner_text()
    chk('keys are added, masked and show state','gsk…1111' in t and 'Лимит до' in t and 'gsk_aaaaaaaa1111' not in t)
    pg.locator('.sh-root').last.get_by_text('Найти модели').click(); pg.wait_for_timeout(700)
    chk('discovered models are listed','llama-3.1-8b-instant' in pg.locator('.sh-root').last.inner_text())
    close_sheets(pg)
    pg.evaluate('OCM.store.set("admin",false)')

    # вход: ник, проверка ИИ, честная карточка ошибки
    c2=b.new_context(viewport={"width":390,"height":780},device_scale_factor=2,has_touch=True,is_mobile=True)
    q=c2.new_page()
    q.on('pageerror',lambda e:errs.append('pageerror: '+str(e)))
    q.add_init_script(mock)
    q.add_init_script("localStorage.setItem('ocm.desktopSeen','true');window.__silent=['big-pickle']")
    q.goto('http://127.0.0.1:8765/index.html')
    q.wait_for_selector('.nick-in',timeout=8000)
    chk('nickname is asked on entry',q.locator('#boot .nick-in').count()==1 and q.locator('.nick-ok').is_disabled())
    q.fill('.nick-in','  Макс<b>  ')
    q.click('.nick-ok')
    q.wait_for_selector('#top .top-menu-btn',timeout=8000)
    chk('nickname is stored clean',q.evaluate('OCM.nick()')=='Максb')
    chk('home greets by nickname','Максb' in q.inner_text('.hub-title'))
    q.wait_for_selector('.aichk.ok',timeout=20000)
    probes=q.evaluate('__srv.probes')
    chk('AI is checked right after entry',len(probes)>=2 and probes[0]['model']['modelID']=='big-pickle' and probes[0]['tools'].get('*') is False)
    chk('silent model is replaced by an answering one',q.evaluate('OCM.S.model.modelID')!='big-pickle' and 'Переключила' in q.inner_text('.aichk'))
    chk('check sessions are deleted and hidden',q.evaluate("OCM.S.sessions.filter(s=>/^OCM:/.test(s.title)).length")==0 and q.evaluate("__srv.sessions.filter(s=>/^OCM:/.test(s.title)).length")==0)
    q.fill('#composer .cbox textarea','привет')
    q.click('#send'); q.wait_for_selector('.msg.assistant',timeout=8000)
    sent=[c for c in q.evaluate('__srv.calls') if c['p'].endswith('prompt_async')][-1]['body']
    chk('model is told the user name','Максb' in sent.get('system',''))
    chk('user name is shown by the message time','Максb' in (q.eval_on_selector('.msg.user .m-body','e=>e.dataset.time||""') or ''))
    q.wait_for_timeout(2500)
    q.evaluate("()=>{const s=OCM.S.sid;window.__sessionStatus={[s]:{type:'retry',attempt:2,message:'Service Unavailable: Провайдер этой модели сейчас не отвечает'}};OCM.onServerEvent(JSON.stringify({type:'session.status',properties:{sessionID:s,status:{type:'retry',attempt:2,message:'Service Unavailable: Провайдер этой модели сейчас не отвечает',next:Date.now()+9000}}}))}")
    q.wait_for_timeout(400)
    card=q.inner_text('.retry-card')
    chk('retry is a readable card','Провайдер не отвечает' in card and 'Service Unavailable' not in card and 'Другая модель' in card)
    chk('no duplicate thinking line while retrying',not q.locator('.st-line').first.is_visible() if q.locator('.st-line').count() else True)
    q.screenshot(path=os.environ.get('SHOTS','/tmp')+'/s_retry.png')
    chk('no dot on the menu button',q.evaluate("getComputedStyle(document.querySelector('.top-menu-btn'),'::after').content") in ('none','normal'))
    c2.close()
    b.close()
except Exception as e:
    errs.append('exception: '+repr(e))
finally:
    srv.terminate()
print('---')
fails=[n for n,c in res if not c]
print(f'{len(res)-len(fails)}/{len(res)} checks passed')
if fails:
    print('FAILED:',fails)
if errs:
    print('ERRORS:')
    for e in errs[:12]: print(' ',e[:220])
sys.exit(1 if (fails or errs) else 0)
