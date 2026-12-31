import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { clientRoutes } from "../apps/gateway/src/client-routes.mjs";
import { prices, safeRoute, rootURL } from "./legacy/wildwork.mjs";
import { normalizeUsage, relay } from "../apps/gateway/src/stream.mjs";
import { createBudgetLedger } from "../apps/gateway/src/budget.mjs";

const A = "one/slow-free", B = "one/also-free", C = "kilo/kilo-auto/free", P = "paid/expensive-free";
const keys = [A,B,C,P,"one/implicit-free","one/paid","one/mapped-free"];
const models = keys.map(id => {
  const [channel, ...parts] = id.split("/");
  return { channel, model: parts.join("/"), rate: id === P ? 3 : 0, explicit: id !== "one/implicit-free" };
});
const state = { accounts: ["one","kilo","paid"].map(group => ({ group, uid: group, credits: 0, plan: "free" })),
  backup_proxy_active: false, compat: { model_map: {} }, model_fallback: [{ from: "one/mapped-free", to: [P] }] };
async function setup(t) {
  const home = await mkdtemp(join(tmpdir(),"switchboard-rates-"));
  t.after(async () => {
    assert.equal(resolve(home, ".."), resolve(tmpdir()));
    await rm(home, { force:true, recursive:true });
  });
  await mkdir(join(home,"data"));
  const write = (rows, fetched = new Date()) => writeFile(join(home,"data","pricing-cache.json"), JSON.stringify({ models: rows, fetched }));
  await write(models);
  return { home, write };
}

test("费率必须明确、唯一、有效，拒绝代理、模型映射和付费回退", async t => {
  const { home, write } = await setup(t);
  assert.equal(rootURL("http://127.0.0.1:7863/v1/"),"http://127.0.0.1:7863");
  await write([...models,{channel:"demo",model:"priced",rate:0.1}]);
  const rates = new Map();
  const table = prices(home,rates);
  assert.equal(rates.get("demo/priced"),0.1);
  assert.equal(table.has("demo/priced"),false);
  assert.equal(rates.has("one/implicit-free"),false);
  assert.equal(rates.get(A),0);
  assert.deepEqual(keys.filter(key => safeRoute(key,state,table)), [A,B,C]);
  assert.equal(safeRoute(C, { ...state, backup_proxy_active:true },table), false);
  assert.equal(safeRoute(C, { ...state, compat:{model_map:{[C]:P}} },table), false);
  await write([...models,models[2]]);
  assert.equal(prices(home).has(C),false);
  await write(models,new Date(0));
  assert.equal(prices(home).size,0);
});

test("独立入口的切换、撤销、持久化与损坏保护", async t => {
  const {home} = await setup(t);
  const store = clientRoutes(home);
  const free = key => key === C;
  assert.equal(store.get("codex").model,"auto-free");
  assert.equal(store.change({id:"codex",model:"auto-team",revision:0},free).status,400);
  assert.equal(store.change({id:"codex",model:P,revision:0},free).status,400);
  assert.equal(store.change({id:"codex",model:C,revision:0},free).status,200);
  assert.equal(store.change({id:"codex",model:"auto",revision:0},free).status,409);
  assert.equal(store.get("claude").model,"auto-free");
  const reopened = clientRoutes(home);
  assert.equal(reopened.get("codex").model,C);
  assert.equal(reopened.change({id:"codex",undo:true,revision:1},free).status,200);
  assert.equal(clientRoutes(home).get("codex").model,"auto-free");
  assert.equal(clientRoutes(home).get("codex").previous,null);
  const file = join(home,"clients","routes.json");
  await writeFile(file,"{");
  const damaged = clientRoutes(home);
  assert.equal(damaged.snapshot().broken,true);
  assert.equal(damaged.change({id:"codex",model:C,revision:0},free).status,503);
  assert.equal(await readFile(file,"utf8"),"{");
});

test("改投重新检查单模型限额，拒绝时保持原预留", async t => {
  const { home } = await setup(t);
  const ledger = createBudgetLedger({ dataDir:home, getLimits:()=>({ tokensByModel:{[B]:1} }) });
  await ledger.load();
  const h = ledger.reserve({ client:"Test", model:A, estTokens:10 });
  assert.equal(h.retarget(B).ok,false);
  assert.equal(ledger.snapshot().pending.tokens,10);
  assert.equal(h.retarget(C).ok,true);
  h.commit(6,{prompt_tokens:4,completion_tokens:2});
  assert.deepEqual(ledger.snapshot().byModel,{[C]:6});
  assert.equal(ledger.snapshot().pending.reqs,0);
});

test("只报总数、缺失用量和矛盾分项均可对账，估算值带标记", async () => {
  const payload = { messages:[{ role:"user",content:"示例" }] };
  for (const [raw, total, split] of [
    [{total_tokens:20},20,true], [{total_tokens:9,completion_tokens:4},9,false],
    [{total_tokens:10,input_tokens:3,output_tokens:2},10,true],
    [{prompt_tokens:6,completion_tokens:3},9,false]
  ]) {
    const value = normalizeUsage(raw,payload,"示例");
    assert.equal(value.prompt_tokens + value.completion_tokens,total);
    assert.equal(value.total_tokens,total);
    assert.equal(value.estimated,false);
    assert.equal(value.split_estimated,split);
  }
  for (const raw of [null, {}, {prompt_tokens:0,completion_tokens:0,total_tokens:0}]) {
    const value = normalizeUsage(raw,payload,"示例");
    assert.ok(value.estimated && value.prompt_tokens > 0 && value.completion_tokens > 0);
    assert.equal(value.prompt_tokens + value.completion_tokens,value.total_tokens);
  }
  const out = [];
  const wire = 'data: {"id":"sample","choices":[{"delta":{"content":"你好"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
  const summary = await relay({body:[Buffer.from(wire)],payload,meta:{protocol:"chat",includeUsage:true},state:{},
    start(){},write(s){out.push(s);}});
  assert.ok(summary.estimated);
  const last = JSON.parse(out.at(-2).slice(6));
  assert.equal(last.id,"sample");
  assert.deepEqual(last.usage,summary);
  assert.equal(out.at(-1).trim(),"data: [DONE]");
});

const frame = (delta,finish_reason=null) => ({choices:[{index:0,delta,finish_reason}]});
async function simulate(protocol,events,out,terminal=true) {
  const wire = events.map(e=>"data: "+JSON.stringify(e)+"\r\n\r\n").join("")+(terminal ? "data: [DONE]" : "");
  const body = (async function*(){for(const b of Buffer.from(wire)) yield Uint8Array.of(b);})();
  return relay({ body, payload:{messages:[]}, meta:{ protocol,echoModel:"auto-free",responseBody:{} }, state:{},
    start(){out.push("start");}, write(s){out.push(s);} });
}
test("空流、仅推理、错误帧和正常 EOF 截断均不能伪装成功",async()=>{
  for(const events of [[],[frame({reasoning_content:"..."}, "length")],[{error:{code:429}}]]) {
    const out = [];
    await assert.rejects(simulate("messages",events,out));
    assert.deepEqual(out,[]);
  }
  const out = [];
  await assert.rejects(simulate("responses",[frame({content:"部分"})],out,false));
  assert.match(out.join(""),/部分/);
  assert.doesNotMatch(out.join(""),/response.completed/);
});
test("UTF-8 分片、工具参数、末帧用量及协议结束信号",async()=>{
  const events = [frame({content:"中文"}),frame({tool_calls:[{index:0,id:"c1",function:{name:"echo",arguments:'{"a":'}}]}),
    frame({tool_calls:[{index:0,function:{arguments:'1}'}}]},"tool_calls"), { choices:[],usage:{prompt_tokens:7,completion_tokens:4} }];
  for(const [p,end,tool] of [["chat","[DONE]","tool_calls"],["messages","message_stop","tool_use"],["responses","response.completed","function_call_arguments.done"]]) {
    const out = [], usage = await simulate(p,events,out);
    assert.equal(usage.total_tokens,11);
    assert.equal(usage.estimated,false);
    assert.equal(out[0],"start");
    for (const term of ["中文",end,tool]) assert.ok(out.join("").includes(term));
  }
});

test("鉴权清单、零价格、渠道 429、故障切换、拒绝付费、客户端归因与离线恢复", async t => {
  const { home, write } = await setup(t);
  let available = true, active = state;
  const called = [];
  const up = createServer(async (req,res) => {
    const send = (status,obj) => { res.writeHead(status, {"content-type":"application/json"}); res.end(JSON.stringify(obj)); };
    if (req.headers.authorization !== "Bearer fixture") return send(401,{});
    if (req.url === "/api/state") return send(200,active);
    if (req.url === "/api/auth/state") return send(200,{});
    if (req.url === "/api/usage") return send(200,{ token:{by_model:[{channel:"old",model:"retired-free",requests:999}]} });
    if (req.url === "/v1/models") return available ? send(200,{data:keys.map(id=>({id,supports_tools:true}))}) : send(503,{});
    if (req.url !== "/v1/chat/completions") return send(404,{});
    let raw = "";
    req.setEncoding("utf8");
    for await (const chunk of req) raw += chunk;
    const { model,stream,stream_options } = JSON.parse(raw);
    called.push(model);
    if (model === A) return send(429,{error:{type:"FreeUsageLimitError",message:"Free usage limit reached"}});
    if (model !== C) return send(500,{error:{message:"Unexpected model"}});
    const usage = {prompt_tokens:5,completion_tokens:2,total_tokens:7};
    if (!stream) return send(200,{model,usage,choices:[{message:{role:"assistant",content:"测试"}}]});
    if (!stream_options?.include_usage) return send(400,{});
    res.writeHead(200,{"content-type":"text/event-stream"});
    for (const event of [frame({role:"assistant"}),frame({content:"好"},"stop"),{choices:[],usage}]) res.write("data: "+JSON.stringify(event)+"\n\n");
    res.end("data: [DONE]\n\n");
  });
  up.listen(0,"127.0.0.1");
  await once(up,"listening");
  const data = join(home,"gateway");
  const child = spawn(process.execPath,[fileURLToPath(new URL("../apps/gateway/src/main.mjs",import.meta.url))],{
    windowsHide:true,env:{...process.env,SWITCHBOARD_DATA:data,SWITCHBOARD_PORT:"0",SWITCHBOARD_HOST:"127.0.0.1",
      SWITCHBOARD_ALLOW_PAID:"0",SWITCHBOARD_TEST_RATES:home,SWITCHBOARD_TEST_UPSTREAM:"http://127.0.0.1:"+up.address().port+"/v1/"} });
  let stderr = "";
  child.stderr.on("data",b=>{stderr+=b});
  try {
    let rt;
    for(let i=0;i<100 && child.exitCode===null;i++) {
      try {rt=JSON.parse(await readFile(join(data,"runtime.json")));break;}catch{await delay(50);}
    }
    assert.equal(rt?.pid,child.pid,stderr);
    const base = "http://127.0.0.1:"+rt.port;
    const get = async path => (await fetch(base+path)).json();
    const post = (path,body) => fetch(base+path,{method:"POST",headers:{"content-type":"application/json","x-client":"test-client"},body:JSON.stringify(body)});
    const message = {messages:[{role:"user",content:"测试"}]};
    assert.equal((await get("/api/health")).ready,3);
    assert.deepEqual((await get("/v1/models")).data.filter(m=>m.tier).map(m=>m.id),[A,B,C]);
    for (const path of ["/v1/chat/completions","/v1/messages","/v1/responses","/api/probe"]) {
      const res = await post(path,{...message,model:P,input:"hi",force:true});
      assert.equal(res.status,403,path);
    }
    assert.equal((await post("/v1/chat/completions",{...message,model:"old/retired-free"})).status,404);
    assert.deepEqual(called,[]);
    const r = await post("/v1/responses",{model:"auto",stream:true,input:"hi"});
    const wire = await r.text();
    assert.match(wire,/response.completed/);
    assert.deepEqual(called,[A,C]);
    const d = (await get("/api/decisions?limit=1"))[0];
    assert.equal(d.failover.from,A);
    assert.equal(d.chosen,C);
    const stats = await get("/api/usage");
    assert.deepEqual(stats.byClient,{"test-client":7});
    assert.deepEqual(stats.byModel,{[C]:7});
    assert.equal((await get("/api/health")).ready,1);

    // 目录还在缓存时改变费率或映射，必须在最后出口即时阻断。
    await write(models.filter(row => row.channel !== "kilo"));
    assert.notEqual((await post("/v1/chat/completions",{...message,model:C})).status,200);
    await write(models);
    active = {...state,backup_proxy_active:true};
    assert.notEqual((await post("/v1/chat/completions",{...message,model:C})).status,200);
    assert.deepEqual(called,[A,C]);
    active = state;
    available = false;
    await get("/api/catalog?refresh=1");
    assert.equal((await post("/v1/responses",{input:"hi"})).status,503);
    available = true;
    await get("/api/catalog?refresh=1");
    assert.equal((await post("/v1/messages",{...message,model:C})).status,200);
    assert.deepEqual(called,[A,C,C]);
    const after = await get("/api/usage");
    assert.equal(after.tokensDay,14);
    assert.equal(after.pending.reqs,0);
    assert.deepEqual(after.byModel,{[C]:14});
    const routes = await get("/api/client-routes");
    assert.equal(routes.clients.length,4);
    const change = (body,origin=base) => fetch(base+"/api/client-routes",{method:"POST",headers:{
      origin,"content-type":"application/json","x-switchboard-action":"route"},body:JSON.stringify(body)});
    assert.equal((await change({id:"codex",revision:0,model:C},"https://example.invalid")).status,403);
    assert.equal((await post("/api/client-routes",{id:"codex",revision:0,model:C})).status,403);
    assert.equal((await change({id:"codex",revision:0,model:P})).status,400);
    assert.equal((await change({id:"codex",revision:0,model:C})).status,200);
    assert.equal((await get("/api/client-routes")).clients.find(c=>c.id==="claude").model,"auto-free");
    assert.equal((await get("/v1/models")).data.some(row=>row.id==="auto-team"),false);
    assert.equal((await post("/api/orchestrate",{goal:"should not run"})).status,403);
    assert.equal((await post("/v1/responses",{input:"test",model:"auto-team"})).status,400);
    for (const profile of routes.clients) {
      const prefix = profile.path + "/v1";
      const list = (await get(prefix+"/models")).data;
      assert.deepEqual(list.map(m=>m.id),["auto-free","auto"]);
      assert.ok(list.every(m=>m.virtual && m.managed));
      if (process.platform === "win32") assert.ok(profile.command.endsWith("connect.ps1' -Client " + profile.id));
      const path = profile.id === "codex" ? "/responses" : profile.id === "claude" ? "/messages" : "/chat/completions";
      const response = await post(prefix+path,{...message,input:"hello",model:"auto-free",stream:true});
      assert.equal(response.status,200);
      assert.match(await response.text(),/好/);
      const d = await get("/api/decisions/"+response.headers.get("x-switchboard-request-id"));
      assert.equal(d.client,profile.name);
      assert.equal(d.clientRoute,profile.id);
      assert.equal(d.model,profile.id==="codex" ? C : "auto-free");
      assert.equal(d.chosen,C);
    }
    assert.equal((await change({id:"codex",revision:1,undo:true})).status,200);
    assert.equal((await get("/api/client-routes")).clients.find(c=>c.id==="codex").model,"auto-free");
    assert.equal((await get("/api/usage")).tokensDay,42);
  } finally {
    if(child.exitCode===null) { const exited=once(child,"exit"); child.kill(); await exited; }
    up.closeAllConnections();
    up.close();
  }
});
