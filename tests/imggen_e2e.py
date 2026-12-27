# Image generation in chat, headless Chromium against the fake server: python3 tests/imggen_e2e.py
# (run.sh prepares UITEST_DIR). SHOTS=<dir> keeps the dark/light renders.
import subprocess, time, sys, os, json
from playwright.sync_api import sync_playwright
UI=os.environ['UITEST_DIR']; SHOTS=os.environ.get('SHOTS',UI)
srv=subprocess.Popen([sys.executable,'-m','http.server','8766','--directory',UI],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
time.sleep(0.8)
mock=open(os.path.join(os.path.dirname(os.path.abspath(__file__)),'mock.js')).read()
res=[];errs=[]
def chk(n,c): res.append(bool(c));print(('PASS ' if c else 'FAIL ')+n)
# neutral landscape placeholder, drawn in the page
LANDSCAPE="""()=>{const c=document.createElement('canvas');c.width=512;c.height=768;const x=c.getContext('2d');
const g=x.createLinearGradient(0,0,0,500);g.addColorStop(0,'#8e959d');g.addColorStop(1,'#dcdfe2');x.fillStyle=g;x.fillRect(0,0,512,768);
x.fillStyle='#eef0f1';x.beginPath();x.arc(372,170,42,0,7);x.fill();
const ridge=(y,col,pts)=>{x.fillStyle=col;x.beginPath();x.moveTo(0,768);x.lineTo(0,y);pts.forEach(p=>x.lineTo(p[0],p[1]));x.lineTo(512,768);x.fill()};
ridge(420,'#9aa1a8',[[90,330],[170,400],[280,270],[380,390],[450,340],[512,385]]);
ridge(470,'#737b83',[[70,430],[180,500],[300,410],[420,480],[512,440]]);
const w=x.createLinearGradient(0,520,0,768);w.addColorStop(0,'#b9bfc4');w.addColorStop(1,'#6d747c');x.fillStyle=w;x.fillRect(0,520,512,248);
ridge(560,'#3f464d',[[40,520],[60,560],[90,505],[120,570],[170,540],[200,590],[200,768],[0,768]].slice(0,6).concat([[230,640],[300,768]]));
x.strokeStyle='rgba(255,255,255,.35)';x.lineWidth=2;for(let i=0;i<9;i++){x.beginPath();x.moveTo(250+i*9,575+i*19);x.lineTo(370+i*11,575+i*19);x.stroke()}
return c.toDataURL('image/png').split(',')[1]}"""
ZEN={'quick-free':{'id':'quick-free','name':'Quick','cost':{'input':0,'output':0},'variants':{'high':{},'minimal':{},'low':{}}},
     'plain-free':{'id':'plain-free','name':'Plain','cost':{'input':0,'output':0}},
     'paid':{'id':'paid','name':'Paid','cost':{'input':1,'output':2}},
     'free-embedding':{'id':'free-embedding','name':'Embedding','cost':{'input':0,'output':0}},
     'free-tts':{'id':'free-tts','name':'TTS','cost':{'input':0,'output':0}},
     'free-painter':{'id':'free-painter','name':'Painter','cost':{'input':0,'output':0},'modalities':{'output':['image']}}}
PROV={'pics':{'name':'Pics','options':{'baseURL':'https://img.test/v1','apiKey':'k-test'},
  'models':{'paint-1':{'name':'Paint 1','modalities':{'input':['text'],'output':['image']}}}}}
PHRASE='горное озеро в утреннем тумане'
def last(pg): return pg.evaluate("(()=>{const a=OCM.imggen.items(OCM.S.sid);return a[a.length-1]})()")
def pct(pg): return int(pg.locator('.ig-card').last.locator('.ig-pct').inner_text().strip('%'))
def until(pg,expr,ms=8000):   # wait_for_function is blocked by the page CSP
    for _ in range(ms//100):
        if pg.evaluate(expr): return
        pg.wait_for_timeout(100)
    raise AssertionError('timeout: '+expr)
def send(pg,text):
    pg.fill('#composer .cbox textarea',text);pg.click('#send')
try:
  with sync_playwright() as p:
    b=p.chromium.launch(args=["--no-sandbox"],executable_path=os.environ.get("CHROME_PATH") or None)
    for theme in ('light','opencode'):
      name='light' if theme=='light' else 'dark'
      ctx=b.new_context(viewport={"width":390,"height":780},device_scale_factor=2,has_touch=True,is_mobile=True)
      pg=ctx.new_page()
      pg.on('pageerror',lambda e:errs.append(str(e)))
      pg.add_init_script(mock)
      pg.add_init_script("localStorage.setItem('ocm.desktopSeen','true');localStorage.setItem('ocm.nickAsked','true');localStorage.setItem('ocm.aiCheck','false')")
      pg.add_init_script("localStorage.setItem('ocm.opts',JSON.stringify({theme:'%s',themeV:4,anim:true,winter:false}))"%theme)
      pg.add_init_script("window.__zenModels=%s;window.__plainDelay=2500"%json.dumps(ZEN))
      pg.goto('http://127.0.0.1:8766/index.html')
      pg.wait_for_selector('#composer .cbox textarea',timeout=8000); pg.wait_for_timeout(900)
      pg.evaluate("async p=>{__srv.config.provider=p;window.__cfg=JSON.stringify({provider:p});await OCM.loadMeta();OCM.setModel('pics','paint-1');OCM.S.variant='high'}",PROV)
      img=pg.evaluate(LANDSCAPE)

      send(pg,PHRASE)
      pg.wait_for_selector('.ig-card.ig-prep',timeout=4000); pg.wait_for_timeout(700)
      card=pg.locator('.ig-card').last
      a=pct(pg)
      chk(name+': prep has dots and percent',card.locator('canvas.ig-dots').count()==1 and a>=0)
      chk(name+': prep has no status text',card.inner_text().strip()=='%d%%'%pct(pg) and pg.locator('.msg.assistant .st-line, .status-line .typing, .lc-play').count()==0)
      box_prep=card.bounding_box()
      pg.screenshot(path=SHOTS+'/img_%s_1_prep.png'%name)

      pg.wait_for_selector('.ig-card.ig-gen',timeout=8000)
      a=pct(pg); pg.wait_for_timeout(5000); b2=pct(pg)
      chk(name+': percent grows while generating',b2>a and b2<95)
      chk(name+': chip shows model and size','Paint 1' in pg.inner_text('.ig-chip') and '512×768' in pg.inner_text('.ig-chip'))
      chk(name+': progress bar present',pg.locator('.ig-gen .ig-bar i').count()==1)
      req=pg.evaluate('__imgReqs')
      chk(name+': images endpoint, provider key, default size',len(req)==1 and req[0]['u']=='https://img.test/v1/images/generations' and req[0]['h']['Authorization']=='Bearer k-test' and req[0]['b']['size']=='512x768' and req[0]['b']['model']=='paint-1')
      chk(name+': translated phrase is put into the template',req[0]['b']['prompt']=='masterpiece, best quality, highly detailed, mountain lake in the morning fog, soft lighting')
      chk(name+': the internet translator was asked, no AI model',pg.evaluate("(__plainReqs||[]).some(u=>/googleapis/.test(u))&&!__srv.calls.some(c=>c.m==='POST'&&/\\/session(\\/[^/]+\\/message)?$/.test(c.p))"))
      pg.wait_for_timeout(200)
      chk(name+': hidden session deleted and not listed',not pg.evaluate("__srv.sessions.some(x=>/^OCM:/.test(x.title))||OCM.S.sessions.some(x=>/^OCM:/.test(x.title))"))
      chk(name+': selection untouched',pg.evaluate("OCM.S.model.providerID+'/'+OCM.S.model.modelID+'/'+OCM.S.variant")=='pics/paint-1/high')
      chk(name+': no chat request',not pg.evaluate("__srv.calls.some(c=>/prompt_async$/.test(c.p))"))
      pg.screenshot(path=SHOTS+'/img_%s_2_gen.png'%name)
      pg.evaluate('OCM.chat.renderAll()'); pg.wait_for_timeout(100)
      chk(name+': re-render keeps percent',pct(pg)>=b2)
      pg.evaluate("OCM.imggen.items(OCM.S.sid)[0].tGen-=900000"); pg.wait_for_timeout(900)
      chk(name+': capped at 95 until the image arrives',pct(pg)==95)

      pg.evaluate('b=>__imgAnswer(200,{data:[{b64_json:b}]})',img)
      pg.wait_for_selector('.ig-card.ig-done img',timeout=8000); pg.wait_for_timeout(900)
      box_done=pg.locator('.ig-card').last.bounding_box()
      chk(name+': same size as placeholder',abs(box_done['height']-box_prep['height'])<2 and abs(box_done['width']-box_prep['width'])<2)
      chk(name+': open, download, share',pg.locator('.ig-done .ig-acts button').count()==3)
      chk(name+': one gray prompt line',pg.locator('.ig-prompt').bounding_box()['height']<30)
      chk(name+': ticker stopped',pg.evaluate('!OCM.imggen.ticking()'))
      pg.screenshot(path=SHOTS+'/img_%s_3_done.png'%name)

      # Google is down: MyMemory takes over
      pg.evaluate('window.__plainDelay=0;window.__plainMode="mymemory"')
      send(pg,'старый маяк')
      pg.wait_for_selector('.ig-card.ig-gen',timeout=15000)
      chk(name+': plain translator reserve sends English prompt',pg.evaluate('__imgReqs[__imgReqs.length-1].b.prompt')=='masterpiece, best quality, highly detailed, an old lighthouse by the sea, soft lighting')
      chk(name+': reserve used MyMemory endpoint',pg.evaluate('(__plainReqs||[]).some(u=>/mymemory/.test(u))'))
      pg.evaluate('window.__plainMode="google"')
      pg.evaluate("__imgAnswer(503,{error:{message:'Service Unavailable'}})")
      pg.wait_for_selector('.ig-card.ig-err, .ig-card.ig-error',timeout=8000); pg.wait_for_timeout(700)
      err=pg.locator('.ig-card.ig-error')
      chk(name+': error has retry and no percent',err.locator('.ig-retry').count()==1 and '%' not in err.inner_text())
      chk(name+': ticker stopped after error',pg.evaluate('!OCM.imggen.ticking()'))
      pg.screenshot(path=SHOTS+'/img_%s_4_error.png'%name)
      pg.click('.ig-retry'); pg.wait_for_selector('.ig-card.ig-gen',timeout=8000)
      pg.evaluate('b=>__imgAnswer(200,{data:[{b64_json:b}]})',img)
      pg.wait_for_timeout(900)
      chk(name+': retry works',last(pg)['phase']=='done')
      # history survives a reload of the store
      sid=pg.evaluate('OCM.S.sid')
      chk(name+': saved on the phone',pg.evaluate("async s=>((await OCM.kv.get('img:'+s))||[]).length",sid)==2)
      chk(name+': order is phrase, image',pg.evaluate("[...document.querySelectorAll('#msgs .msg')].map(m=>m.classList.contains('user')?'u':'a').join('')")=='uaua')
      send(pg,'Кароче сгенерируй мне банан на дереве'); pg.wait_for_selector('.ig-card.ig-gen',timeout=8000)
      chk(name+': chatter is cut before translating',pg.evaluate('__imgReqs[__imgReqs.length-1].b.prompt')=='masterpiece, best quality, highly detailed, banana on a tree, soft lighting')
      pg.evaluate('b=>__imgAnswer(200,{data:[{b64_json:b}]})',img); pg.wait_for_selector('.ig-card.ig-done img',timeout=8000); pg.wait_for_timeout(300)
      # translators down: offline dictionary still translates known words
      pg.evaluate('window.__plainMode="fail"')
      send(pg,'Фури кошка, без одежды')
      pg.wait_for_selector('.ig-card.ig-gen',timeout=15000)
      chk(name+': offline dictionary reserve',pg.evaluate('__imgReqs[__imgReqs.length-1].b.prompt')=='masterpiece, best quality, highly detailed, furry cat without clothes, soft lighting')
      pg.evaluate('b=>__imgAnswer(200,{data:[{b64_json:b}]})',img)
      pg.wait_for_selector('.ig-card.ig-done img',timeout=8000)
      # unknown words and everything down: honest error, Russian never sent
      nreq=pg.evaluate('__imgReqs.length')
      send(pg,'абвгдежз зиклмноп')
      pg.wait_for_selector('.ig-card.ig-error .ig-retry',timeout=15000); pg.wait_for_timeout(400)
      chk(name+': no Russian prompt sent when everything fails',pg.evaluate('__imgReqs.length')==nreq)
      chk(name+': translation error is honest','английский' in pg.locator('.ig-card.ig-error').inner_text())
      pg.evaluate('window.__plainMode="google"')
      # a text model asks through `liry-image`: the app takes the request file and answers next to it
      pg.evaluate("""()=>{const f=window.__q={'/tmp/liry-t2i/aaaaaa111111.req':JSON.stringify({op:'list'})},ls=OC.ls,rd=OC.readText,wr=OC.writeText,fs=OC.fs;
        OC.ls=p=>p==='/tmp/liry-t2i'?JSON.stringify({ok:true,items:Object.keys(f).map(k=>({name:k.split('/').pop(),dir:false}))}):ls(p);
        OC.readText=p=>p in f?JSON.stringify({ok:true,text:f[p]}):rd(p);
        OC.writeText=(p,t)=>{if(p.startsWith('/tmp/liry-t2i/')){f[p]=t;return JSON.stringify({ok:true})}return wr(p,t)};
        OC.fs=(op,p,x)=>{if(op==='delete')delete f[p];return fs(op,p,x)}}""")
      until(pg,"'/tmp/liry-t2i/aaaaaa111111.res' in __q")
      got=pg.evaluate("JSON.parse(__q['/tmp/liry-t2i/aaaaaa111111.res'])")
      chk(name+': text model can list image models',got['ok'] and [m['id'] for m in got['models']]==['pics/paint-1'])
      n=pg.evaluate('__imgReqs.length')
      pg.evaluate("__q['/tmp/liry-t2i/bbbbbb222222.req']=JSON.stringify({prompt:'a banana on a tree'})")
      until(pg,'__imgReqs.length>%d'%n)
      pg.evaluate('b=>__imgAnswer(200,{data:[{b64_json:b}]})',img)
      until(pg,"'/tmp/liry-t2i/bbbbbb222222.res' in __q")
      got=pg.evaluate("JSON.parse(__q['/tmp/liry-t2i/bbbbbb222222.res'])")
      chk(name+': text model gets the picture back',got['ok'] and got['model']=='pics/paint-1' and got['src'].startswith('data:image/') and pg.evaluate('__imgReqs[__imgReqs.length-1].b.prompt')=='a banana on a tree')
      chk(name+': request file removed',not pg.evaluate("Object.keys(__q).some(k=>/\\.req$/.test(k))"))
      # a text model still goes to chat
      pg.evaluate("OCM.setModel('opencode','quick-free')"); send(pg,'привет')
      pg.wait_for_timeout(700)
      chk(name+': text model sends a normal chat request',pg.evaluate("__srv.calls.some(c=>/prompt_async$/.test(c.p))"))
      ctx.close()
    b.close()
finally:
    srv.terminate()
print('---\n%d/%d checks passed'%(sum(res),len(res)))
if errs: print('ERRORS:',errs[:5])
sys.exit(0 if all(res) and not errs else 1)
