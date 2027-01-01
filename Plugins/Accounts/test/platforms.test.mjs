import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {mkdtemp,readFile,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {manager} from '../accounts.mjs';
import {vault} from '../vault.mjs';
import {adapters} from '../adapters.mjs';
import {catalog} from '../ui/catalog.mjs';

const reply=(data,status=200)=>Response.json(data,{status});
const day='2027-01-01';
const start=Date.parse(day+'T09:55:00+08:00');
const minute=60000;
const core=process.env.SB_TEST_CORE;
const regions=['qodercn','qodercom','minimax','traework','raccoon','loomy'];
function mock(region) {
  const state={region,now:start,claim:0,refresh:0,access:randomUUID(),refreshValue:randomUUID(),calls:[],uid:randomUUID()};
  const clock=()=>state.now;
  const current=()=>state.claim?70:50;
  function rotate() {
    state.access=randomUUID();
    state.refreshValue=randomUUID();
    state.refresh++;
  }
  async function send(url,opt) {
    const {hostname:host,pathname:path}=new URL(url);
    state.calls.push({host,path,method:opt.method});
    assert.equal(opt.redirect,'error');
    assert.equal(opt.credentials,'omit');
    const h=opt.headers;
    const form=new URLSearchParams(opt.body);
    const body=opt.body?.startsWith('{') ? JSON.parse(opt.body) : {};
    if (region.startsWith('qoder')) {
      assert.equal(host,region==='qodercn'?'openapi.qoder.com.cn':'openapi.qoder.sh');
      if(path.endsWith('deviceToken/poll')) return reply({token:state.access,refresh_token:state.refreshValue,expires_in:3600,user_id:state.uid});
      if(path.endsWith('deviceToken/refresh')) {
        assert.equal(body.refresh_token,state.refreshValue);
        rotate();
        return reply({device_token:state.access,refresh_token:state.refreshValue,expires_in:3600000});
      }
      assert.equal(h.Authorization,'Bearer '+state.access);
      if(path.endsWith('quota/usage')) return reply({userQuota:{remaining:current()-10},addOnQuota:{remaining:10}});
      if(path.endsWith('/campaigns')) return reply({showCampaign:true,claimable:true,campaigns:[
        {actionType:'VIEW_DETAILS',campaignId:'ignore',claimStatus:'CLAIMED'},
        {actionType:'CLAIM_BENEFIT',campaignId:'yesterday',claimStatus:'CLAIMED',endAt:start/1000-1},
        {actionType:'CLAIM_BENEFIT',campaignId:'tomorrow',claimStatus:'CLAIMABLE',startAt:start+86400000},
        {actionType:'CLAIM_BENEFIT',campaignId:'today',claimStatus:{status:'CLAIMABLE'},benefit:{kind:'CREDITS'}}
      ]});
      if(path.endsWith('/today/claim')){state.claim++;return reply({status:'CLAIMED',benefit:{amount:20}});}
    }
    if (region==='minimax') {
      if(path.endsWith('/device/code')) {
        state.challenge=form.get('code_challenge');
        state.device=randomUUID();
        return reply({device_code:state.device,verification_uri:'https://account.minimax.cn/',interval:5,expires_in:600});
      }
      if(path.endsWith('/oauth2/token')) {
        if(form.get('grant_type')==='refresh_token') {
          assert.equal(form.get('refresh_token'),state.refreshValue);
          rotate();
        } else {
          assert.equal(state.device,form.get('device_code'));
          assert.equal(state.challenge,createHash('sha256').update(form.get('code_verifier')).digest('base64url'));
          if(state.pending?.length)return reply({error:state.pending.shift()},400);
        }
        return reply({token_type:'Bearer',access_token:state.access,refresh_token:state.refreshValue,expires_in:3600});
      }
      assert.equal(h.Authorization,'Bearer '+state.access);
      if(path.endsWith('/credit/details'))return reply({details:[{remaining_amount:String(current())}]});
      if(path.endsWith('/signin/claim')){state.claim++;return reply({data:{claim_result:1,points:20}});}
    }
    if(region==='traework') {
      if(path.endsWith('ExchangeToken')) {
        if(body.RefreshToken){
          assert.equal(body.RefreshToken,state.refreshValue);
          rotate();
        } else {
          assert.equal(body.AuthCode,state.code);
          assert.equal(state.challenge,createHash('sha256').update(body.CodeVerifier).digest('base64url'));
        }
        return reply({Result:{Token:state.access,RefreshToken:state.refreshValue,TokenExpireAt:(clock()+60*minute)/1000}});
      }
      assert.equal(h.Authorization,'Cloud-IDE-JWT '+state.access);
      if(path.endsWith('/web_user_ent_usage'))return reply({user_entitlement_pack_list:[
        {entitlement_base_info:{available_endpoint:1,quota:{credits_limit:999}},usage:{credits_amount:0}},
        {entitlement_base_info:{available_endpoint:2,quota:{credits_limit:100}},usage:{credits_amount:100-current()}}
      ]});
      if(path.endsWith('/status'))return reply({enable:true,checked_in:!!state.claim});
      if(path.endsWith('/claim')){state.claim++;return reply({success:true,credits:20});}
    }
    if(region==='loomy') {
      assert.equal(h.token,state.access);
      if(path.endsWith('/records'))return reply({data:{balance:30,dailyBalance:current()-30,availableBalance:current()}});
      if(path.endsWith('/daily-check-in')){assert.equal(body.businessDate,day);state.claim++;}
      return reply({success:true,data:{dailyCheckIn:{businessDate:day,status:state.claim?'claimed':'available',amount:20}}});
    }
    if(region==='raccoon') {
      if(path.endsWith('/refresh')) {
        assert.equal(body.refresh_token,state.refreshValue);
        rotate();
        return reply({code:0,data:{access_token:state.access,refresh_token:state.refreshValue,expires_in:3600}});
      }
      assert.equal(h.Authorization,'Bearer '+state.access);
      if(path.endsWith('/balance'))return reply({code:0,data:{available_points:current(),daily_points:current()-10,monthly_points:10}});
      if(path.endsWith('/setting_info')) {
        state.claim++;
        return reply({code:0,data:{point_grant_popups:[{source:'monthly',points:150},{source:'daily',points:20}]}});
      }
    }
    throw Error('Unexpected URL');
  }
  state.api=adapters(send,clock);
  state.clock=clock;
  return state;
}

async function authorize(service,f){
  const region=f.region;
  if(catalog[region].site) {
    return service.run({op:'authorize',region,value:region==='loomy'?f.access:f.refreshValue});
  }
  const job=await service.run({op:'start',region});
  if(region==='traework'){
    const u=new URL(job.url);
    f.challenge=u.searchParams.get('code_challenge');
    const callback=new URL(u.searchParams.get('auth_callback_url'));
    assert.equal(callback.hostname,'127.0.0.1');
    assert.equal((await fetch(callback.origin+'/bad')).status,400);
    callback.searchParams.set('state','mismatch');
    assert.equal((await fetch(callback)).status,400);
    callback.searchParams.set('state',u.searchParams.get('state'));
    f.code=randomUUID();
    callback.searchParams.set('authCodeInfo',JSON.stringify({AuthCode:f.code}));
    assert.equal((await fetch(callback)).status,200);
  }
  f.now+=6000;
  return service.run({op:'poll',id:job.id});
}
function memory(){
  const db=new Map();
  return {read:async()=>structuredClone([...db.values()]), save:async a=>db.set(a.id,structuredClone(a)),
    remove:async id=>db.delete(id)};
}

for(const region of regions) test(region+' login, renewal, scheduled claim, receipt, balance, restart and removal',async()=>{
  const f=mock(region);
  const store=memory();
  const make=()=>manager({store,api:f.api,clock:f.clock});
  const service=make();
  const result=await authorize(service,f);
  const a=result.accounts[0];
  assert.equal(a.balance,50);
  assert.equal(a.region,region);
  assert.equal(a.auto,false);
  assert.equal(f.claim,0);
  assert.equal(a.renewable,region!=='loomy');
  for(const secret of [f.access,f.refreshValue,f.uid]) assert.equal(JSON.stringify(result).includes(secret),false);
  await service.run({op:'settings',id:a.id,time:'10:00',auto:true});
  f.now+=56*minute;
  const restarted=make();
  await Promise.all([restarted.tick(),restarted.tick()]);
  const [after]=(await restarted.run({op:'list'})).accounts;
  assert.equal(after.checked,true);
  assert.equal(after.reward,20);
  assert.equal(after.balance,70);
  assert.equal(f.claim,1);
  assert.equal(f.refresh,region==='loomy'?0:region==='raccoon'?2:1);
  if(region!=='loomy')assert.equal(after.expires,f.now+3600000);
  else await assert.rejects(restarted.run({op:'renew',id:a.id}),/auth/);
  await make().tick();
  assert.equal(f.claim,1);
  assert.ok(f.calls.every(r=>!/chat|completion|models|purchase|recharge|subscription/i.test(r.path)));
  await restarted.run({op:'remove',id:a.id});
  assert.equal((await store.read()).length,0);
});

test('OAuth polling respects provider slow_down and does not store rejected grants',async()=>{
  const f=mock('minimax'),store=memory();
  f.pending=['authorization_pending','slow_down','access_denied'];
  const svc=manager({store,api:f.api,clock:f.clock});
  const l=await svc.run({op:'start',region:'minimax'});
  assert.ok(!JSON.stringify(l).includes(f.device));
  const poll=()=>svc.run({op:'poll',id:l.id});
  assert.equal((await poll()).interval,5000);
  f.now+=5000;
  assert.ok((await poll()).pending);
  f.now+=5000;
  assert.equal((await poll()).interval,10000);
  f.now+=5000;
  assert.equal((await poll()).interval,10000);
  assert.equal(f.pending.length,1);
  f.now+=5000;
  await assert.rejects(poll(),/auth/);
  assert.equal((await store.read()).length,0);
  await assert.rejects(poll(),/expired/);
});

test('no cross-provider credential submission, arbitrary endpoint, or persisted rejected session',async()=>{
  const store=memory(), destinations=[];
  const api=adapters(async (url,opt)=>{
    destinations.push(new URL(url).hostname);
    return reply({success:false,code:401,data:{balance:10}},401);
  });
  const svc=manager({api,store});
  for(const region of ['cn','global','qodercn','qodercom','minimax','traework','constructor','__proto__','https://example.invalid']) {
    await assert.rejects(svc.run({op:'authorize',region,value:randomUUID()}),/input/);
  }
  assert.equal(destinations.length,0);
  for(const region of ['loomy','raccoon']) {
    await assert.rejects(svc.run({op:'authorize',region,value:randomUUID()}),/auth/);
  }
  assert.deepEqual(destinations,['loomyad.xunfei.cn','xiaohuanxiong.com']);
  assert.equal((await store.read()).length,0);
});

test('strict daily receipt and balance checks reject missing data, stale receipts and unrelated campaigns',async()=>{
  const f=mock('loomy');
  let calls=0;
  const api=adapters(async()=>{
    calls++;
    return reply({success:true,data:{dailyCheckIn:{status:'claimed',businessDate:'2026-12-30'}}});
  },f.clock);
  const auth={region:'loomy',access:randomUUID()};
  await assert.rejects(api.activity(auth),/retry/);
  await assert.rejects(api.claim(auth,{day}),/unknown/);
  await assert.rejects(api.balance(auth),/format/);
  assert.equal(calls,3);
  const pending=adapters(async()=>reply({campaigns:[
    {actionType:'CLAIM_BENEFIT',claimStatus:'CLAIMABLE',benefit:{kind:'OTHER'},campaignId:'bad'},
    {actionType:'CLAIM_BENEFIT',claimStatus:'CLAIMED',endAt:start-1},
    {actionType:'VIEW_DETAILS',claimStatus:'CLAIMED'}
  ]}),f.clock);
  assert.deepEqual(await pending.activity({...auth,region:'qodercn'}),{active:false,done:false});
  const bad=adapters(async()=>reply({campaigns:[
    {actionType:'CLAIM_BENEFIT',claimStatus:'CLAIMABLE',campaignId:'../unsafe'}
  ]}));
  await assert.rejects(bad.activity({...auth,region:'qodercom'}),/format/);
});

test('cancel and timeout release the TRAE callback listener',async()=>{
  for(const op of ['cancel','expire']){
    const f=mock('traework');
    const svc=manager({api:f.api,store:memory(),clock:f.clock});
    const l=await svc.run({op:'start',region:'traework'});
    const callback=new URL(l.url).searchParams.get('auth_callback_url');
    if(op==='cancel') await svc.run({op,id:l.id});
    else {
      f.now+=6*minute;
      await assert.rejects(svc.run({op:'poll',id:l.id}),/expired/);
    }
    await assert.rejects(fetch(callback,{signal:AbortSignal.timeout(2000)}));
  }
});

test('MiniMax rejects foreign device links, negative grants and expired authorizations',async()=>{
  const f=mock('minimax');
  const api=adapters(async()=>reply({verification_uri:'https://example.invalid/',device_code:randomUUID(),interval:5,expires_in:300}));
  await assert.rejects(api.start('minimax'),/format/);
  const deny=adapters(async()=>reply({base_resp:{status_code:1},data:{claim_result:1,points:999}}));
  await assert.rejects(deny.claim({region:'minimax',access:randomUUID()}),/rejected/);
  const svc=manager({store:memory(),api:f.api,clock:f.clock});
  const job=await svc.run({op:'start',region:'minimax'});
  f.now+=601000;
  await assert.rejects(svc.run({op:'poll',id:job.id}),/expired/);
});

test('six independent Windows account records persist without plaintext credentials or labels',
  {skip:!core || process.platform!=='win32'},async()=>{
  const {worker}=await import(pathToFileURL(join(core,'Source/apps/gateway/src/account-worker.mjs')));
  const root=await mkdtemp(join(tmpdir(),'sb-multi-'));
  const store=vault(root,worker);
  const secrets=[];
  for (const region of regions) {
    const f=mock(region);
    const svc=manager({store,api:f.api,clock:f.clock});
    await authorize(svc,f);
    secrets.push(f.uid,f.access,f.refreshValue);
  }
  const rows=await store.read();
  assert.equal(rows.length,regions.length);
  assert.deepEqual(new Set(rows.map(a=>a.auth.region)),new Set(regions));
  const dir=join(root,'AccountsPlugin');
  const files=await readdir(dir);
  assert.equal(files.length,regions.length);
  for(const file of files) {
    const saved=await readFile(join(dir,file),'utf8');
    assert.ok(!secrets.some(secret=>saved.includes(secret)) && !saved.includes('"label"'));
  }
  for(const row of rows) await store.remove(row.id);
  assert.deepEqual(await store.read(),[]);
});
