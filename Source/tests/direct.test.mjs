import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {randomUUID} from "node:crypto";
import {setTimeout as pause} from "node:timers/promises";
import {directProviders} from "../apps/gateway/src/direct.mjs";
import {accountStore,localAction} from "../apps/gateway/src/providers.mjs";
import {worker,installed} from "../apps/gateway/src/account-worker.mjs";

function temp(t){
  const path=mkdtempSync(join(tmpdir(),"sb-direct-"));
  t.after(()=>rmSync(path,{recursive:true,force:true}));
  return path;
}
test("Windows user-bound key storage and separation of key purposes",{skip:!installed()},async()=>{
  const key=randomUUID(),group="unit";
  const r=await worker({op:"protect",group,key});
  assert.ok(r.sealed&&!r.sealed.includes(key));
  assert.equal((await worker({op:"unprotect",group,sealed:r.sealed})).key,key);
  assert.equal((await worker({op:"unprotect",group:"other",sealed:r.sealed})).error,"seal");
});
test("no legacy address or credential, strict zero-rate routes, body filtering and provider outage",async t=>{
  const log=[];let fail=false;
  const fetcher=async(url,opts={})=>{
    log.push([url,opts]);assert.doesNotMatch(url,/localhost|127\.0\.0\.1|7863/);
    if(url.includes("kilo.ai")){
      if(fail)throw Error("offline");
      if(url.endsWith("/models"))return Response.json({data:[
        {id:"test-free",pricing:{prompt:"0",completion:"0"}},
        {id:"partial-free",pricing:{prompt:"0"}},
        {id:"paid-free",pricing:{prompt:"0",completion:"0",request:"1"}},
        {id:"bogus-free",pricing:{prompt:"",completion:false}},
        {id:"kilo-auto/free",pricing:{prompt:"0",completion:"0"}}]});
      return Response.json({ok:true});
    }
    if(url.includes("models.dev"))return Response.json({opencode:{models:{"zen-free":{cost:{input:0,output:0}}}}});
    return Response.json({data:[{id:"zen-free"},{id:"missing-free"}]});
  };
  const p=directProviders({data:temp(t),port:()=>18076,fetcher});
  assert.deepEqual([...(await p.catalog()).free],["kilo/test-free","oczen/zen-free"]);
  await p.dispatch({model:"kilo/test-free",messages:[],api_key:"x",provider:"paid",models:["paid"]});
  const [,req]=log.at(-1);
  assert.equal(req.headers.authorization,undefined);
  assert.deepEqual(JSON.parse(req.body),{messages:[],model:"test-free"});
  await assert.rejects(p.dispatch({model:"kilo/paid-free",messages:[]}));
  fail=true;
  assert.deepEqual([...(await p.catalog(true)).free],["oczen/zen-free"]);
  await assert.rejects(p.dispatch({model:"kilo/test-free",messages:[]}));
  fail=false;assert.equal((await p.catalog(true)).free.size,2);
  assert.equal(log.filter(([,v])=>v.method==="POST").length,1);
});
test("custom provider keys never reach catalog, rate drift blocks forwarding",async t=>{
  const data=temp(t),port=()=>18076,secret=randomUUID();
  let paid=false,posts=0;
  const run=async j=>j.op==="protect"?{ok:true,sealed:"encrypted-value"}:{ok:true,key:secret};
  const fetcher=async(url,opts)=>{
    if(!url.includes("example.com"))throw Error("unavailable");
    assert.equal(opts.headers.authorization,"Bearer "+secret);
    if(opts.method==="POST"){posts++;return Response.json({ok:true})}
    return Response.json({data:[{id:"foo",pricing:{prompt:"0",completion:paid?"1":"0"}},{id:"bar-free"}]});
  };
  const p=directProviders({data,port,fetcher,run});
  const {revision}=(await p.catalog()).management;
  const body={action:"addModels",revision,existing:false,name:"mine",models:["foo","bar-free"],base:"https://example.com/v1",key:secret};
  await assert.rejects(p.manage({...body,name:"raccoon"}));
  await assert.rejects(p.manage({...body,base:"http://127.0.0.1:7863/v1"}));
  await p.manage(body);
  await assert.rejects(p.manage(body));
  const directory=await p.catalog();
  assert.deepEqual([...directory.free],["mine/foo"]);
  assert.ok(!JSON.stringify(directory).includes(secret));
  assert.ok(!readFileSync(join(data,"clients","providers.json"),"utf8").includes(secret));
  await p.dispatch({model:"mine/foo",messages:[]});
  paid=true;await assert.rejects(p.dispatch({model:"mine/foo",messages:[]}));
  assert.equal(posts,1);
  await p.manage({action:"removeChannel",name:"mine",revision:directory.management.revision});
  assert.equal((await p.catalog()).management.channels.length,0);
});
test("account actions are strictly local and same-origin",()=>{
  const headers={host:"127.0.0.1:7861",origin:"http://127.0.0.1:7861","content-type":"application/json","x-switchboard-action":"providers"};
  assert.equal(localAction({headers},7861),true);
  assert.equal(localAction({headers:{...headers,origin:"https://example.com"}},7861),false);
});

test("broken account state cannot disable anonymous services or be overwritten",async t=>{
  const data=temp(t),options={data,port:()=>18076},file=join(data,"clients","providers.json");
  accountStore(options);
  writeFileSync(file,"{");
  const p=directProviders({...options,fetcher:async url=>{
    if(!url.includes("kilo.ai"))throw Error("offline");
    return Response.json({data:[{id:"test-free",pricing:{prompt:"0",completion:"0"}}]});
  }});
  const directory=await p.catalog();
  assert.equal(directory.management,null);
  assert.deepEqual([...directory.free],["kilo/test-free"]);
  assert.match(directory.issues[0],/渠道文件/);
  await assert.rejects(async()=>p.manage({action:"schedule",times:[]}),/暂停/);
  assert.equal(readFileSync(file,"utf8"),"{");
});
