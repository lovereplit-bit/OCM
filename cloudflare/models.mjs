// Only the Worker sees upstream credentials. A member token is separate from the admin token.
const list = async env => (await env.NEWS.list({prefix:'model:',limit:40})).keys;
const read = (env,name)=>env.NEWS.get(name,'json');
const call = (entry,body,ms)=>fetch(entry.url+'/chat/completions',{
  method:'POST',redirect:'error',signal:AbortSignal.timeout(ms),
  headers:{Authorization:'Bearer '+entry.key,'Content-Type':'application/json'},
  body:JSON.stringify({...body,model:entry.model})
});
async function probe(env,name,entry){
  let online=false;
  try{
    const response=await call(entry,{messages:[{role:'user',content:'Reply OK'}],max_tokens:8},15000);
    online=response.ok&&!!(await response.json()).choices?.[0]?.message?.content?.trim();
  }catch{}
  await env.NEWS.put('health:'+name,JSON.stringify({online,version:entry.version}),{expirationTtl:660});
  return online;
}
export async function checkModels(env){
  for(const {name} of await list(env)){
    const entry=await read(env,name);
    if(entry)await probe(env,name,entry);
  }
}
async function available(env,name,entry){
  const check=await read(env,'health:'+name);
  return !!(entry&&check?.online&&check.version===entry.version);
}
export async function models(req,env,admin,member,json){
  const path=new URL(req.url).pathname;
  if(!env.NEWS)return json({error:'kv_not_bound'},500);
  if(!admin&&!member)return json({error:'unauthorized'},401);
  if(path==='/v1/models'&&req.method==='GET'){
    const data=[];
    for(const {name} of await list(env)){
      const entry=await read(env,name);
      if(!entry)continue;
      const online=await available(env,name,entry);
      if(online||admin)data.push({id:name.slice(6),object:'model',online});
    }
    return json({object:'list',data});
  }
  if(path.startsWith('/manage/')&&admin){
    const id=path.slice(8);
    if(!/^[a-zA-Z0-9_-]{1,60}$/.test(id))return json({error:'invalid_id'},400);
    const name='model:'+id;
    if(req.method==='DELETE'){
      await env.NEWS.delete(name);await env.NEWS.delete('health:'+name);
      return json({ok:true});
    }
    if(req.method!=='PUT')return json({error:'method'},405);
    const {url,model,key}=await req.json().catch(()=>({}));
    if(!/^https:\/\/[\w.-]+(?::\d+)?(?:\/[\w./-]*)?$/.test(url)||typeof key!=='string'||!key.trim()||typeof model!=='string'||!model.trim())return json({error:'invalid_provider'},400);
    const entry={url:url.replace(/\/+$/,''),model,key,version:crypto.randomUUID()};
    await env.NEWS.put(name,JSON.stringify(entry));
    return json({online:await probe(env,name,entry)});
  }
  if(path==='/v1/chat/completions'&&member&&req.method==='POST'){
    const body=await req.json().catch(()=>null);
    if(!/^[a-zA-Z0-9_-]{1,60}$/.test(body?.model||'')||!Array.isArray(body.messages))return json({error:'invalid_request'},400);
    const name='model:'+body.model,entry=await read(env,name);
    if(!await available(env,name,entry))return json({error:'offline'},503);
    const {messages,stream,temperature,tools,tool_choice,top_p,stop}=body;
    try{
      const response=await call(entry,{messages,stream,temperature,tools,tool_choice,top_p,stop,max_tokens:Math.min(Number(body.max_tokens)||4096,8192)},120000);
      if(!response.ok)return json({error:'upstream'},502);
      return new Response(response.body,{headers:{'Content-Type':stream?'text/event-stream':'application/json'}});
    }catch{return json({error:'unavailable'},502)}
  }
  return json({error:'forbidden'},403);
}
