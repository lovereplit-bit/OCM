(function(){
const srv={sessions:[],msgs:{},calls:[],config:{provider:{}},mcp:{ctx7:{status:'connected'},broken:{status:'failed',error:'spawn error'}}};window.__srv=srv;
const DEF={version:'1.0.8',code:1,user:'dev@example.com',name:'Dev',guest:false,googleConfigured:true,installed:true,core:'v1.18.5',perms:{microphone:true,notifications:true,files:true,install:true,battery:false},flags:{snd_done:true,snd_action:true,snd_quota:false,noseccomp:false},ready:true,online:true};
const route=(method,path,body)=>{const u=new URL('http://x'+path),p=u.pathname;const parsedBody=body?JSON.parse(body):null;srv.calls.push({method,p,q:u.search,body:parsedBody});
 if(p==='/global/config'&&method==='PATCH'&&parsedBody){
  if(parsedBody.provider){srv.config.provider=Object.assign(srv.config.provider||{},parsedBody.provider)}
  else if(parsedBody.$schema&&window.__cfg){try{const c=JSON.parse(window.__cfg);srv.config.provider=c.provider||{}}catch(_){}}
  return srv.config;
 }
 if(p==='/config/providers'){
  const base=[{id:'opencode',name:'OpenCode Zen',models:{
   'big-pickle':{id:'big-pickle',name:'Big Pickle',limit:{context:200000},cost:{input:0,output:0},variants:{low:{},high:{}}},
   'gpt-x':{id:'gpt-x',name:'GPT X',limit:{context:100000},cost:{input:1,output:2}},
   'claude-super-long-preview-ultra-experimental-context-window-1m':{id:'claude-super-long-preview-ultra-experimental-context-window-1m',name:'Claude Super Long Preview Ultra Experimental Context Window 1M',limit:{context:1000000},cost:{input:0,output:0},variants:{low:{},high:{}}}}}];
  for(const [pid,pdef] of Object.entries(srv.config.provider||{})){
   const models={};
   for(const [mid,mdef] of Object.entries(pdef.models||{})){
    models[mid]=Object.assign({id:mid,providerID:pid,name:mdef.name||mid},mdef);
   }
   base.push({id:pid,name:pdef.name||pid,source:'config',env:[],options:pdef.options||{},models});
  }
  if(window.__zenModels)base[0].models=window.__zenModels;
  return{providers:base,default:{opencode:'big-pickle'}};
 }
 if(p==='/experimental/console/orgs')return window.__orgs!==undefined?window.__orgs:{orgs:[{accountEmail:'dev@example.com',orgName:'Org',active:true}]};
 if(p==='/provider')return{all:[{id:'opencode',name:'OpenCode'},{id:'opencode-go',name:'OpenCode Go',models:{'glm-5':{id:'glm-5',name:'GLM 5',cost:{input:1}},'kimi-k3':{id:'kimi-k3',name:'Kimi K3',cost:{input:1}}}},{id:'anthropic',name:'Anthropic'}],connected:['opencode'],default:{}};
 if(p==='/provider/auth')return{anthropic:[{type:'oauth',label:'Claude Pro/Max'},{type:'api',label:'API key'}]};
 if(p==='/agent')return[{name:'build',mode:'primary',description:'Default agent'},{name:'plan',mode:'primary',description:'Read-only'},{name:'general',mode:'subagent',description:'Search'},{name:'liry-local',mode:'primary',description:'phone'}];
 if(p==='/command')return[{name:'review',description:'Review changes'}];
 if(p==='/config')return{plugin:['oh-my-openagent@latest','opencode-gemini-auth']};
 if(p==='/project')return[{id:'p1',worktree:'/root/app'}];
 if(p==='/vcs')return{branch:'main'};
 if(p==='/session'&&method==='GET')return srv.sessions;
 if(p==='/session'&&method==='POST'){srv.seq=(srv.seq||0)+1;const s={id:'ses_'+srv.seq,title:(parsedBody&&parsedBody.title)||'New session - 2026',time:{created:Date.now(),updated:Date.now()},directory:u.searchParams.get('directory')||'/root'};srv.sessions.unshift(s);srv.msgs[s.id]=[];return s}
 if(p==='/session/status')return window.__sessionStatus||{};
 if(method==='DELETE'&&/^\/session\/[^/]+$/.test(p)){const id=p.split('/')[2];srv.sessions=srv.sessions.filter(s=>s.id!==id);delete srv.msgs[id];return true}
 if(method==='POST'&&/^\/session\/[^/]+\/message$/.test(p)){
  const sid=p.split('/')[2],own=srv.sessions.find(x=>x.id===sid);
  if(own&&own.title==='OCM: запрос картинки'){(srv.rewrites=srv.rewrites||[]).push(parsedBody);
   if(window.__zenFail||(window.__zenFailTimes>0&&(window.__zenFailTimes--,1)))return{info:{role:'assistant',error:{name:'APIError',data:{message:'Service Unavailable'}}},parts:[]};
   return{info:{role:'assistant'},parts:[{type:'text',text:window.__zenReply!=null?(Array.isArray(window.__zenReply)?window.__zenReply.shift():window.__zenReply):'"masterpiece, best quality, detailed, mountain lake, morning fog, pine forest, soft light, wide shot"'}]}}
  const svg=window.__iconSvg||'<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9.4" fill="none" stroke="currentColor" stroke-width="1.7" opacity=".4"/><path fill="currentColor" opacity=".55" d="M3.9 10.4a1.1 1.1 0 0 1 2.2 0v3.2a1.1 1.1 0 0 1-2.2 0z"/><path fill="currentColor" opacity=".8" d="M7.4 7.8a1.1 1.1 0 0 1 2.2 0v8.4a1.1 1.1 0 0 1-2.2 0z"/><path fill="currentColor" d="M10.9 5a1.1 1.1 0 0 1 2.2 0v14a1.1 1.1 0 0 1-2.2 0z"/><path fill="currentColor" opacity=".8" d="M14.4 7.8a1.1 1.1 0 0 1 2.2 0v8.4a1.1 1.1 0 0 1-2.2 0z"/><path fill="currentColor" opacity=".55" d="M17.9 10.4a1.1 1.1 0 0 1 2.2 0v3.2a1.1 1.1 0 0 1-2.2 0z"/></svg>';
  const info={id:'msg_icon_'+sid,sessionID:sid,role:'assistant',providerID:parsedBody&&parsedBody.model&&parsedBody.model.providerID,modelID:parsedBody&&parsedBody.model&&parsedBody.model.modelID,time:{created:Date.now(),completed:Date.now()}};
  const parts=[{id:'prt_icon_'+sid,sessionID:sid,messageID:info.id,type:'text',text:svg}];
  (srv.msgs[sid]=srv.msgs[sid]||[]).push({info,parts});
  return{info,parts};
 }
 if(/\/session\/[^/]+\/message$/.test(p))return srv.msgs[p.split('/')[2]]||[];
 if(/\/(todo|diff)$/.test(p))return[];
 if(p==='/permission'||p==='/question')return[];
 if(p==='/file')return[{name:'src',path:'src',absolute:'/root/src',type:'directory',ignored:false},{name:'main.py',path:'main.py',absolute:'/root/main.py',type:'file',ignored:false},{name:'README.md',path:'README.md',absolute:'/root/README.md',type:'file',ignored:false}];
 if(p==='/file/status')return[{path:'main.py',added:2,removed:1,status:'modified'}];
 if(p==='/file/content')return{type:'text',content:'import os\nprint("hi")\n'};
 if(method==='GET'&&p==='/mcp'){const out=Object.assign({},srv.mcp);out.pin={status:srv.pinAuthed?'connected':'needs_auth'};return out}
 if(method==='POST'&&/^\/mcp\/[^/]+\/auth\/callback$/.test(p)){const n=decodeURIComponent(p.split('/')[2]);srv.pinAuthed=true;srv.mcp[n]={status:'connected'};return{status:'connected'}}
 if(method==='POST'&&/^\/mcp\/[^/]+\/auth$/.test(p))return{authorizationUrl:'https://auth.example/authorize?state=s1',oauthState:'s1'};
 if(method==='DELETE'&&/^\/mcp\/[^/]+\/auth$/.test(p)){const n=decodeURIComponent(p.split('/')[2]);if(srv.mcp[n])srv.mcp[n]={status:'needs_auth'};return{}}
 if(method==='POST'&&/^\/mcp\/[^/]+\/(connect|disconnect)$/.test(p)){const n=decodeURIComponent(p.split('/')[2]);const act=p.split('/')[3];
   srv.mcp[n]={status:act==='disconnect'?'disabled':((window.__mcpNeedsAuth||[]).includes(n)?'needs_auth':'connected')};return{[n]:srv.mcp[n]}}
 if(method==='POST'&&p==='/mcp'){const n=parsedBody.name;const hdrs=parsedBody.config&&parsedBody.config.headers;
   srv.mcp[n]={status:hdrs||!(window.__mcpNeedsAuth||[]).includes(n)?'connected':'needs_auth'};return{[n]:srv.mcp[n]}}
 if(p==='/lsp')return[];
 if(p==='/find/file')return['main.py','src/'];
 if(/prompt_async$/.test(p)){const sid=p.split('/')[2],ses=srv.sessions.find(x=>x.id===sid);
   if(ses&&/^OCM:/.test(ses.title)){const b=JSON.parse(body);(srv.probes=srv.probes||[]).push(b);
     const bad=(window.__silent||[]).includes(b.model.modelID);
     srv.msgs[sid]=[{info:{id:'a'+sid,sessionID:sid,role:'assistant',error:bad?{name:'APIError',data:{message:'Service Unavailable: Провайдер этой модели сейчас не отвечает'}}:undefined},parts:bad?[]:[{type:'text',text:'OK'}]}];return{}}
   window.__lastSid=sid;
   setTimeout(()=>window.__onPrompt(JSON.parse(body)),30);return{}}
 if(/permission/.test(p))return true;
 return{}};
let sse=false;
window.__push=ev=>OCEvent('sse',{t:'data',d:JSON.stringify({directory:'/root',payload:ev})});
window.__st=Object.assign({},DEF);
window.__mkSt=o=>Object.assign({},DEF,o);
window.OC={
 insets:()=>JSON.stringify({t:0,b:0,l:0,r:0,kb:0}),
 setTheme:dark=>srv.dark=dark,setImmersive:on=>srv.immersive=on,
 keepAwake:on=>srv.awake=on,attachMode:accepts=>srv.accepts=accepts,
 state:()=>JSON.stringify(window.__st),
 signIn(){window.__signIn=1},signInEmail(v){window.__st=window.__mkSt({user:v,name:String(v).split('@')[0],guest:false});setTimeout(()=>OCEvent('signin',{ok:true}),5)},
 signInGuest(fresh){window.__guestCalls=(window.__guestCalls||0)+1;window.__st=window.__mkSt(Object.assign({},window.__st,{user:'guest-7f3a9c21@device.local',name:'Гость-7F3A',guest:true,pw:'Xy12Ab34Cd56Ef78'}));setTimeout(()=>OCEvent('signin',{ok:true,guest:true}),5)},
 signOut(){window.__st=window.__mkSt({user:'',name:'',guest:false});setTimeout(()=>OCEvent('signedout',{}),5)},
 
 install(){if(window.__failInstall){window.__failInstall=0;OCEvent('install',{error:'Не удалось распаковать элемент «usr/bin» — ENOSPC'});return}OCEvent('install',{pct:10});setTimeout(()=>OCEvent('install',{done:true}),20)},
 resetInstall(){window.__resetInstall=1;OCEvent('install',{pct:30});setTimeout(()=>OCEvent('install',{done:true}),20)},
 start(){setTimeout(()=>OCEvent('ready',{}),10)},restartServer(){window.__restarted=1},resetConfig(){window.__resetConfig=1},minimize(){},grant(k){window.__granted=k},setFlag(k,v){(window.__flags=window.__flags||{})[k]=v},testSound(){},notify(k,t,m){(window.__notified=window.__notified||[]).push([k,t,m])},setVoiceChatActive(v){window.__voiceChatActive=!!v},
 http(id,m,p,b){const delay=(window.__httpDelayFor&&window.__httpDelayFor(m,p))||4;setTimeout(()=>{try{OCEvent('http',{id,status:200,ct:'application/json',body:JSON.stringify(route(m,p,b))})}catch(e){OCEvent('http',{id,status:500,ct:'text/plain',body:String(e)})}},delay)},
 extHttp(id,m,u,h,b){
  if(/\/images\/generations$/.test(u)){(window.__imgReqs=window.__imgReqs||[]).push({m,u,h:JSON.parse(h),b:JSON.parse(b)});
   window.__imgAnswer=(status,data)=>OCEvent('exthttp',{id,ok:status<300,status,ct:'application/json',body:JSON.stringify(data)});return}
  if(/mymemory\.translated\.net|translate\.googleapis\.com/.test(u)){(window.__plainReqs=window.__plainReqs||[]).push(u);
   const mode=window.__plainMode||'google';
   let code=200,body='';
   const ru=decodeURIComponent((/[?&]q=([^&]*)/.exec(u)||[])[1]||'');
   const en={'горное озеро в утреннем тумане':'mountain lake in the morning fog','старый маяк':'an old lighthouse by the sea','банан на дереве':'Banana on a tree'}[ru]||'';
   const google=/googleapis/.test(u);
   if(mode==='fail'||(mode==='mymemory'&&google)){code=503;body='{}'}
   else if(google){if(en)body=JSON.stringify([[[en,ru]]]);else{code=503;body='{}'}}
   else body=JSON.stringify(en?{responseData:{translatedText:en},responseStatus:200}:{responseData:{translatedText:'MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY'},responseStatus:429});
   setTimeout(()=>OCEvent('exthttp',{id,ok:code<300,status:code,ct:'application/json',body}),window.__plainDelay||6);return}
  const hfm=/^https:\/\/huggingface\.co\/api\/models(.*)$/.exec(u);
  if(hfm){const sha='a'.repeat(64);const out=/^\/author\/image-ckpt\/tree\/main$/.test(hfm[1])?[{type:'file',path:'art_v1.safetensors',size:2000*1048576,lfs:{oid:sha,size:2000*1048576}},{type:'file',path:'art.vae.safetensors',size:300*1048576,lfs:{oid:sha,size:300*1048576}}]
     :/^\/author\/[^\/?]+$/.test(hfm[1])?{tags:[]}
     :/\/tree\/main$/.test(hfm[1])
     ?[{type:'file',path:'model-q4_k_m.gguf',size:900*1048576,lfs:{oid:sha,size:900*1048576}},{type:'file',path:'model-q8_0.gguf',size:9000*1048576,lfs:{oid:sha,size:9000*1048576}},{type:'file',path:'README.md',size:10}]
     :[{id:'author/Found-Model-GGUF',downloads:42}];
   setTimeout(()=>OCEvent('exthttp',{id,ok:true,status:200,ct:'application/json',body:JSON.stringify(out)}),6);return}
  const hub=/^https:\/\/hub\.test(\/.*)$/.exec(u);
  if(hub){const H=window.__hub=window.__hub||{keys:[],models:[{id:'groq/llama-3.3-70b-versatile',provider:'groq',model:'llama-3.3-70b-versatile',base:'',name:'Llama 3.3 70B',enabled:true,available:true}]};
   window.__hubCalls=(window.__hubCalls||[]).concat([m+' '+hub[1]]);
   const P=hub[1],body=b?JSON.parse(b):{};let out={status:200},code=200;
   const auth=JSON.parse(h||'{}').Authorization||'';
   if(P==='/v1/models')out={object:'list',data:H.models.filter(x=>x.available&&x.enabled).map(x=>({id:x.id,name:x.name,provider:x.provider}))};
   else if(P==='/admin/state'){if(auth!=='Bearer adm'){code=403;out={error:'forbidden'}}else out={providers:{groq:{name:'Groq',models:['llama'],keyHint:''},gemini:{name:'Google Gemini',models:[],keyHint:''},custom:{name:'Свой API',models:[],keyHint:'',custom:true}},keys:H.keys,models:H.models,settings:{}}}
   else if(P==='/admin/keys'&&m==='POST'){const ks=String(body.keys).split(/\n/).filter(Boolean);ks.forEach((k,i)=>H.keys.push({id:'g_'+H.keys.length,provider:body.provider,group:body.provider,base:'',label:'',key:k.slice(0,3)+'…'+k.slice(-4),status:i?'exhausted':'ok',until:Date.now()+3600e3,reason:i?'daily':'',used:0,dayUsed:0}));out={added:ks.length,dup:0}}
   else if(P==='/admin/discover'){out={ok:true,models:['llama-3.3-70b-versatile','llama-3.1-8b-instant'],fallback:false}}
   else if(P==='/admin/models'){H.models=body.models.map(x=>Object.assign({id:x.provider+'/'+x.model,available:true},x));out={ok:true}}
   else if(P==='/admin/ping'){out={ok:true,ms:120,status:200,kind:'ok',models:['m1','m2']}}
   setTimeout(()=>OCEvent('exthttp',{id,ok:code<300,status:code,ct:'application/json',body:JSON.stringify(out)}),6);return}
  setTimeout(()=>OCEvent('exthttp',{id,ok:false,status:0,ct:'',body:'',err:'mock offline'}),4)},
 drop(){},sseStart(){sse=true;setTimeout(()=>OCEvent('sse',{t:'open'}),5)},sseStop(){},wsOpen(id){setTimeout(()=>{OCEvent('ws',{id,t:'open'});OCEvent('ws',{id,t:'msg',d:'root@phone:~# '})},5)},wsSend(id,t){(window.__wsSent=window.__wsSent||[]).push(t)},wsClose(){},
 ls:p=>JSON.stringify({ok:true,path:p,items:[{name:'app',dir:true},{name:'notes.txt',dir:false}]}),fs:()=>JSON.stringify({ok:true}),readText:p=>JSON.stringify(/\.py$/.test(p)?{ok:true,text:'import os\nimport sys\n\ndef main():\n    print("hi")\n    return 0\n\nclass A:\n    pass\n\nif __name__ == "__main__":\n    main()\n'}:{ok:true,text:'abc'}),writeText:()=>JSON.stringify({ok:true}),
 cfgRead:()=>window.__cfg||'{\n // comment\n "plugin":["a"],\n "mcp":{"ctx7":{"type":"remote","url":"https://m.example/mcp","enabled":true},"pin":{"type":"remote","url":"https://api.pinterest.com/mcp","enabled":true}}\n}',cfgWrite(t){window.__cfg=t;return JSON.stringify({ok:true})},readLog:()=>'log line',
 pickFile(k,d){window.__picked=[k,d]},pickPath(){window.__pickPath=(window.__pickPath||0)+1},copy(t){window.__copied=t},pasteText:()=>'pasted',share(t){window.__shared=t},openLink(u){window.__opened=u},
 openApp(t){return true},preparePreview(p){return ''},startVoiceInput(l){window.__voiceStarts=(window.__voiceStarts||0)+1},stopVoiceInput(){},cancelVoiceInput(){},localModel(id){window.__local=id},ttsSelect(id){window.__voice=id},ttsStatus:()=>JSON.stringify({ready:false,downloaded:false}),ttsPrepare(){window.__ttsPrepared=1},ttsSpeak(t,s){return -1},ttsStop(){},ttsDelete(){},
 isOnline(){return window.__offline!==true},
 cacheMediaImage(id,s,f){setTimeout(()=>OCEvent('media_cached',{id,ok:true,path:'/root/media/'+f,name:f,url:s}),5)},
 saveMediaImage(s,f){setTimeout(()=>OCEvent('media_saved',{ok:true,name:f||'image.png'}),5)},
 shareImage(s,f){window.__sharedImage=[s,f]},
 checkUpdates(){setTimeout(()=>OCEvent('update',{core:'v1.18.6'}),5)},applyAppUpdate(){},applyCoreUpdate(){}
};
window.__onPrompt=b=>{const sid=window.__lastSid||'ses_1';const P=(part)=>__push({type:'message.part.updated',properties:{part:Object.assign({sessionID:sid},part)}});
 __push({type:'session.updated',properties:{info:srv.sessions.find(x=>x.id===sid)||srv.sessions[0]}});
 __push({type:'message.updated',properties:{info:{id:b.messageID,sessionID:sid,role:'user',time:{created:Date.now()}}}});
 P({id:'prt_u1',messageID:b.messageID,type:'text',text:b.parts[0].text});
 const aid=OCM.mid();
 __push({type:'message.updated',properties:{info:{id:aid,sessionID:sid,role:'assistant',providerID:'opencode',modelID:'big-pickle',time:{created:Date.now()},tokens:{input:1200,output:300,reasoning:0,cache:{read:0,write:0}}}}});
 __push({type:'session.status',properties:{sessionID:sid,status:{type:'busy'}}});
 P({id:'prt_a1',messageID:aid,type:'reasoning',text:'thinking about it',time:{start:1}});
 P({id:'prt_a2',messageID:aid,type:'text',text:'Hel'});
 __push({type:'message.part.delta',properties:{sessionID:sid,messageID:aid,partID:'prt_a2',field:'text',delta:'lo **world**\n```py\nprint(1)\n```'}});
 P({id:'prt_a3',messageID:aid,type:'tool',tool:'bash',callID:'c1',state:{status:'running',input:{command:'ls -la',description:'List files'},metadata:{output:'total 0'},time:{start:1}}});
 setTimeout(()=>{P({id:'prt_a3',messageID:aid,type:'tool',tool:'bash',callID:'c1',state:{status:'completed',input:{command:'ls -la',description:'List files'},output:'total 0\nmain.py',metadata:{exit:0},title:'ls',time:{start:1,end:2}}});
  P({id:'prt_a4',messageID:aid,type:'tool',tool:'edit',callID:'c2',state:{status:'completed',input:{filePath:'/root/main.py'},output:'ok',metadata:{diff:'--- a\n+++ b\n@@ -1 +1 @@\n-x\n+y'},time:{start:1,end:2}}});
  __push({type:'permission.asked',properties:{id:'per_1',sessionID:sid,permission:'bash',patterns:['rm -rf build'],metadata:{}}});
  __push({type:'session.diff',properties:{sessionID:sid,diff:[{file:'main.py',before:'x\n',after:'y\n',additions:1,deletions:1}]}});
  __push({type:'session.idle',properties:{sessionID:sid}})},60)};
})();
