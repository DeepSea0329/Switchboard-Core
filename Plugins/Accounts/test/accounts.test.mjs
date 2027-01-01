import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp, readFile, readdir, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createServer} from 'node:http';
import {manager} from '../accounts.mjs';
import {mount} from '../plugin.mjs';
import {vault} from '../vault.mjs';
import {workbuddy, Problem, parsePackages} from '../workbuddy.mjs';
import {transform} from '../setup.mjs';

const minute = 60000;
const stamp = Date.parse('2026-12-30T09:59:00+08:00');
const runLogin = async f => {
  const login = await f.service.run({op:'start',region:'cn',label:'Local'});
  assert.equal((await f.service.run({op:'poll',id:login.id})).pending,true);
  f.now += 4000;
  return (await f.service.run({op:'poll',id:login.id})).accounts.at(-1);
};
function fixture() {
  const f = {now: stamp, saved: new Map(), claims:0, renewals:0, reads:0, uid: randomUUID(), value: 30};
  const store = {
    async read() { return structuredClone([...f.saved.values()]); },
    async save(a) { f.saved.set(a.id, structuredClone(a)); },
    async remove(id) { f.saved.delete(id); }
  };
  const api = {
    async start() { return {state:randomUUID(),url:'https://example.invalid/'}; },
    async poll(region) { return {region,uid:f.uid,tenant:'',refresh:randomUUID(),access:randomUUID(),
      expires:f.now+60*minute,renewAt:f.now+55*minute}; },
    async activity() { return {done: false, active: true}; },
    async claim() { f.claims++; f.value+=7; return 7; },
    async balance() { f.reads++; return [{left:f.value,total:60,ends:f.now+120*minute}]; },
    async renew(s) { f.renewals++; return {...s,refresh:randomUUID(),access:randomUUID(),
      expires:f.now+60*minute,renewAt:f.now+55*minute}; }
  };
  f.api = api;
  f.store = store;
  f.restart = () => { f.service = manager({api,store,clock:()=>f.now}); };
  f.list = async () => (await f.service.run({op:'list'})).accounts;
  f.do = async (op,id,opts={}) => (await f.service.run({op,id,...opts})).accounts[0];
  f.restart();
  return f;
}

test('login, cancel, timeout and duplicate account do not expose credentials', async () => {
  const f = fixture();
  const l = await f.service.run({op:'start',region:'cn'});
  assert.equal(l.state,undefined);
  await assert.rejects(f.service.run({op:'start',region:'cn'}),/busy/);
  await f.do('cancel',l.id);
  await assert.rejects(f.do('poll',l.id),/expired/);
  const second = await f.service.run({op:'start',region:'cn'});
  f.now+=6*minute;
  await assert.rejects(f.do('poll',second.id),/expired/);
  const a = await runLogin(f);
  assert.equal(a.balance,30);
  assert.equal(a.auto,false);
  assert.equal((await runLogin(f)).id,a.id);
  assert.equal((await f.list()).length,1);
  for (const secret of [f.uid,f.saved.get(a.id).auth.access,f.saved.get(a.id).auth.refresh]) {
    assert.ok(!JSON.stringify(await f.list()).includes(secret));
  }
  f.uid=randomUUID();
  const b=await runLogin(f);
  assert.notEqual(b.id,a.id);
  await f.do('remove',a.id);
  f.restart();
  assert.deepEqual((await f.list()).map(v=>v.id),[b.id]);
});

test('automatic catch-up, manual overlap, next day, pause and persistence', async () => {
  const f = fixture();
  const {id} = await runLogin(f);
  await assert.rejects(f.do('settings',id,{auto:true,time:'25:00'}),/input/);
  await f.do('settings',id,{auto:true,time:'10:00'});
  await f.service.tick();
  assert.equal(f.claims,0);
  f.now+=minute;
  await Promise.all([f.service.tick(),f.do('check',id),f.service.tick()]);
  const [a]=await f.list();
  assert.equal(a.checked,true);
  assert.equal(a.reward,7);
  assert.equal(a.balance,37);
  f.restart();
  await f.service.tick();
  assert.equal(f.claims,1);
  f.now+=1450*minute;
  await f.service.tick();
  assert.equal(f.claims,2);
  assert.equal(f.renewals,1);
  await f.do('settings',id,{auto:false,time:'10:00'});
  f.now+=1440*minute;
  await f.service.tick();
  assert.equal(f.claims,2);
});

test('inactivity, unavailable status, or previous sign-in never triggers a claim', async () => {
  const f=fixture(), {id}=await runLogin(f);
  f.api.activity=async()=>({active:false,done:false});
  assert.equal((await f.do('check',id)).checkIssue,'inactive');
  f.api.activity=async()=>{throw new Problem('offline');};
  assert.equal((await f.do('check',id)).checkIssue,'offline');
  f.api.activity=async()=>({active:true,done:true});
  assert.equal((await f.do('check',id)).checked,true);
  assert.equal(f.claims,0);
});

test('lost response persists attempt before submit and only rechecks after restart',async()=>{
  const f=fixture(), {id}=await runLogin(f);
  f.api.claim=async()=>{
    f.claims++;
    assert.equal(f.saved.get(id).attempt,'2026-12-30');
    throw new Problem('offline');
  };
  assert.equal((await f.do('check',id)).uncertain,true);
  f.restart();
  assert.equal((await f.do('check',id)).checkIssue,'unknown');
  assert.equal(f.claims,1);
  f.api.activity=async()=>({active:true,done:true});
  assert.equal((await f.do('check',id)).checked,true);
});

test('token rotation survives balance outage, cached figures expire, revocation stops jobs',async()=>{
  const f=fixture(), {id}=await runLogin(f);
  const old=f.saved.get(id).auth.refresh;
  f.now+=55*minute;
  f.api.balance=async()=>{
    assert.notEqual(f.saved.get(id).auth.refresh,old);
    throw new Problem('offline');
  };
  await f.service.tick();
  f.restart();
  const [a] = await f.list();
  assert.equal(a.balance,30);
  assert.equal(a.issue,'offline');
  assert.equal(a.renewed,f.now);
  assert.equal(f.renewals,1);
  f.now+=66*minute;
  assert.equal((await f.list())[0].balance,0);
  let calls=0;
  f.api.renew=async()=>{calls++; throw new Problem('auth');};
  await f.service.tick();
  assert.equal((await f.list())[0].blocked,true);
  await f.service.tick();
  assert.equal(calls,1);
  await runLogin(f);
  assert.equal((await f.list())[0].blocked,false);
});

test('refresh retry backs off and a new balance can recover from an early 401',async()=>{
  const f=fixture(), {id}=await runLogin(f);
  const renew=f.api.renew;
  let attempts=0;
  f.api.renew=async s=>{attempts++; if(attempts===1)throw new Problem('rate'); return renew(s);};
  f.now+=56*minute;
  await f.service.tick();
  f.now+=minute;
  await f.service.tick();
  assert.equal(attempts,1);
  f.now+=30*minute;
  await f.service.tick();
  assert.equal(attempts,2);
  const t=f.saved.get(id).auth.access;
  f.api.balance=async s=>{if(s.access===t)throw new Problem('auth');return [{left:40,total:40}];};
  assert.equal((await f.do('sync',id)).balance,40);
  assert.equal(attempts,3);
});

test('broken vault or failed pre-claim save freezes changes',async()=>{
  const f=fixture(), {id}=await runLogin(f);
  f.store.save=async()=>{throw Error('disk');};
  await assert.rejects(f.do('check',id),/storage/);
  assert.equal(f.claims,0);
  await assert.rejects(f.do('remove',id),/storage/);
  f.restart();
  f.store.read=async()=>{throw Error('broken');};
  await assert.rejects(f.list(),/storage/);
  assert.equal(f.saved.size,1);
});

test('package calculations respect cycle, zero, negative, expiry and missing fields',()=>{
  const r=parsePackages([
    {CycleCapacitySize:10,CycleCapacityRemain:0,CapacityRemain:10,CycleEndTime:'2026-12-30 09:59:00'},
    {CapacityRemain:-5,CapacitySize:10},{CycleCapacityRemain:7,CycleCapacityUsed:3}
  ]);
  assert.deepEqual(r.map(x=>x.left),[0,0,7]);
  assert.equal(r[0].ends,stamp);
  assert.equal(r[2].total,10);
  assert.throws(()=>parsePackages([{}]),/format/);
});

const reply = (data,code=0,msg='') => Response.json({code,data,msg});
test('both WorkBuddy regions use separate destinations, only renewal carries refresh credentials', async()=>{
  for (const region of ['cn','global']) {
    const origin = region==='cn'?'https://copilot.tencent.com':'https://www.workbuddy.ai';
    const billing = region==='cn'?'https://www.codebuddy.cn':origin;
    const access = randomUUID(), refresh = randomUUID(), uid = randomUUID(), state = randomUUID();
    const history = [];
    const api = workbuddy(async (text,options)=>{
      const u = new URL(text);
      history.push({u,...options});
      if (u.pathname.endsWith('/state')) return reply({state,authUrl:origin+'/login'});
      if (u.pathname.endsWith('/token')) return reply({accessToken:access,refreshToken:refresh,expiresIn:3600});
      if (u.pathname.endsWith('/account')) return reply({uid});
      if (u.pathname.endsWith('/refresh')) return reply({accessToken:randomUUID(),expiresIn:3600});
      if (u.pathname.endsWith('/checkin-activity-status')) return reply({active:true,today_checked_in:false});
      if (u.pathname.endsWith('/daily-checkin')) return reply({today_credit:10});
      if (u.pathname.endsWith('/get-user-resource')) return reply({Response:{Data:{Accounts:[{CapacityRemain:14}]}}});
      throw Error('Unexpected request');
    },()=>stamp);
    const job = await api.start(region);
    const s = await api.poll(region,job.state);
    assert.equal(s.uid,uid);
    assert.equal((await api.activity(s)).done,false);
    assert.equal(await api.claim(s),10);
    assert.equal((await api.balance(s))[0].left,14);
    assert.equal((await api.renew(s)).refresh,refresh);
    assert.equal(history.length,7);
    for (const h of history) {
      assert.equal(h.redirect,'error');
      assert.equal(h.u.origin,h.u.pathname.startsWith('/v2/billing/') ? billing:origin);
      assert.equal(h.headers['X-Refresh-Token'],h.u.pathname.endsWith('/refresh') ? refresh : undefined);
      assert.ok(!h.u.href.includes(refresh) && !h.u.href.includes(access));
    }
  }
});

test('rejects foreign authorization URLs, expired token, malformed status and ambiguous billing results', async()=>{
  const s = {region:'cn'};
  const make = r => workbuddy(async()=>r);
  await assert.rejects(make(reply({state:randomUUID(),authUrl:'https://copilot.tencent.com.bad.invalid/'})).start('cn'),/format/);
  await assert.rejects(make(reply({active:true})).activity(s),/format/);
  await assert.rejects(make(reply({})).balance(s),/format/);
  await assert.rejects(make(reply({})).claim(s),/unknown/);
  await assert.rejects(make(new Response(null,{status:401})).balance(s),/auth/);
  await assert.rejects(make(reply(null,500,'test upstream error')).balance(s),/^Error: rejected$/);
  assert.equal(await make(reply(null,1,'今天已签到')).claim(s),null);
});

test('loopback plugin blocks unauthenticated, cross-site, oversized and spoofed-host writes', async t=>{
  const root=await mkdtemp(join(tmpdir(),'sb-plugin-'));
  const token=randomUUID();
  const server=createServer((req,res)=>gateway.handle(req,res,req.url));
  const gateway=await mount({home:'<button class="nav" data-view="routing">',worker:async()=>({}),
    data:root,port:()=>server.address().port,admin:token,api:fixture().api});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const origin='http://127.0.0.1:'+server.address().port;
  const headers={'content-type':'application/json','x-sb-admin':token,'x-switchboard-action':'accounts',origin};
  const post=(h={},body='{"op":"list"}')=>fetch(origin+'/plugins/accounts/api',{method:'POST',headers:{...headers,...h},body});
  assert.deepEqual(await (await post()).json(),{accounts:[]});
  for (const overrides of [{origin:'https://example.invalid'},{'x-sb-admin':''},
    {'content-type':'text/plain'},{'x-switchboard-action':'other'}]) assert.equal((await post(overrides)).status,403);
  assert.equal((await post({},'x'.repeat(4097))).status,413);
  assert.equal((await post({},'{')).status,400);
  const head={};
  await gateway.handle({headers:{host:'rebinding.invalid:1234'},socket:{remoteAddress:'127.0.0.1'},method:'POST'},
    {writeHead(status){head.status=status;},end(){}},'/plugins/accounts/api');
  assert.equal(head.status,403);
  const page=await fetch(origin+'/plugins/accounts/');
  assert.ok(page.headers.get('content-security-policy').includes("frame-ancestors 'none'"));
  assert.ok(!(await page.text()).includes(token));
});

const core = process.env.SB_TEST_CORE;
test('Core compatibility installer is repeatable and only accepts the exact production file', {skip:!core}, async()=>{
  const src=await readFile(join(core,'Source/apps/gateway/src/main.mjs'),'utf8');
  const base=transform(src,false), active=transform(base,true);
  assert.notEqual(active,base);
  assert.equal(transform(active,true),active);
  assert.equal(transform(active,false),base);
  assert.throws(()=>transform(base+'//local change',true));
  assert.throws(()=>transform(active+'//local change',false));
});

test('real Windows key helper protects the whole record across restart and refuses substituted files',
  {skip: !core || process.platform!=='win32'}, async()=>{
  const {worker}=await import(pathToFileURL(join(core,'Source/apps/gateway/src/account-worker.mjs')));
  const root=await mkdtemp(join(tmpdir(),'sb-vault-'));
  const store=vault(root,worker);
  const f=fixture();
  const start=()=>manager({api:f.api,store,clock:()=>f.now});
  f.service=start();
  const a=await runLogin(f);
  const [record]=await store.read();
  const folder=join(root,'AccountsPlugin');
  assert.deepEqual(await readdir(folder),[a.id+'.vault']);
  const file=join(folder,a.id+'.vault');
  const raw=await readFile(file,'utf8');
  assert.ok([f.uid,record.auth.access,record.auth.refresh,a.label].every(value=>!raw.includes(value)));
  f.service=start();
  assert.deepEqual((await f.list())[0].balance,30);
  await f.do('settings',a.id,{time:'10:00',auto:true});
  f.now+=56*minute;
  await start().tick();
  assert.equal(f.claims,1);
  assert.equal(f.renewals,1);
  assert.equal((await store.read())[0].packages[0].left,37);
  await f.do('remove',a.id);
  assert.deepEqual(await store.read(),[]);
  await writeFile(join(folder,randomUUID()+'.vault'),raw);
  await assert.rejects(start().run({op:'list'}),/storage/);
});
