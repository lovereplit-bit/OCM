import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../cloudflare/news-worker.js';

test('Shared catalog: admin writes, member chat, health check, removal',async t=>{
  const kv=new Map();
  const env={ADMIN_TOKEN:'test-admin',MEMBER_TOKEN:'test-member',NEWS:{
    get:k=>kv.has(k)?JSON.parse(kv.get(k)):null, put:(k,v)=>kv.set(k,v),
    delete:k=>kv.delete(k),list:({prefix})=>({keys:[...kv.keys()].filter(k=>k.startsWith(prefix)).map(name=>({name}))})
  }};
  let offline=false;
  t.mock.method(globalThis,'fetch',async(url,params)=>{
    assert.equal(url,'https://provider.example/v1/chat/completions');
    assert.equal(JSON.parse(params.body).model,'example');
    return Response.json({choices:[{message:{content:offline?'':'OK'}}]});
  });
  const call=(path,token=env.MEMBER_TOKEN,method='GET',body)=>worker.fetch(
    new Request('https://worker.example/'+path,{method,headers:{Authorization:'Bearer '+token},body:JSON.stringify(body)}),env);
  const catalog=async()=> (await (await call('v1/models')).json()).data;
  const entry={url:'https://provider.example/v1',key:'test-provider',model:'example'};
  assert.equal((await call('manage/demo',env.MEMBER_TOKEN,'PUT',entry)).status,403);
  assert.equal((await call('manage/demo',env.ADMIN_TOKEN,'PUT',entry)).status,200);
  assert.deepEqual(await catalog(),[{id:'demo',object:'model',online:true}]);
  const chat=()=>call('v1/chat/completions',env.MEMBER_TOKEN,'POST',{model:'demo',messages:[{role:'user',content:'hi'}]});
  assert.equal((await chat()).status,200);
  for(const down of [true,false]){
    offline=down;
    let done;
    worker.scheduled({},env,{waitUntil:p=>done=p});
    await done;
    assert.equal((await catalog()).length,down?0:1);
    assert.equal((await chat()).status,down?503:200);
  }
  await call('manage/demo',env.ADMIN_TOKEN,'DELETE');
  assert.deepEqual(await catalog(),[]);
});
