// Qoder PKCE and MiniMax device authorization. See LICENSE.providers.
import {randomBytes} from 'node:crypto';
import {bearer,ensure,millis,pkce,points,session,token,valid} from './transport.mjs';

const sites = {
  qodercn: ['https://qoder.com.cn','https://openapi.qoder.com.cn'],
  qodercom:['https://qoder.com','https://openapi.qoder.sh']
};
// Shared public OAuth application identifier.
const qoderClient = 'e883ade2-e6e3-4d6d-adf7-f92ceff5fdcb';
const campaigns = '/sash/api/v1/me/campaigns';
export function qoder(call,clock) {
  function signed(s,path,post=false) {
    return call(sites[s.region][1]+path, {headers:{...bearer(s),'Accept-Language':'zh-CN'},
      json:post?{}:undefined});
  }
  function readToken(region,r,old) {
    const access = r.token || r.device_token;
    const ttl = Number(r.expires_in || 0);
    // Device polls use seconds, refresh responses use milliseconds.
    const expires = millis(r.expires_at) || (ttl>0 ? clock()+ttl*(old || ttl>31622400 ? 1:1000) : 0);
    const uid = r.user_id ?? r.uid;
    return session(region,{access,refresh:r.refresh_token||old?.refresh,expires,
      uid:typeof uid==='string' || Number.isSafeInteger(uid) ? String(uid) : undefined},clock(),old);
  }
  return {
    async start(region) {
      const nonce = String(clock()) + randomBytes(10).toString('hex');
      const {challenge,verifier}=pkce();
      const query = new URLSearchParams({nonce,challenge,challenge_method:'S256',client_id:qoderClient});
      return {url:sites[region][0]+'/device/selectAccounts?'+query,state:{nonce,verifier},interval:5000};
    },
    async poll(region,{nonce,verifier}) {
      const query = new URLSearchParams({nonce,verifier,challenge_method:'S256'});
      const r=await call(sites[region][1]+'/api/v1/deviceToken/poll?'+query,{poll:true});
      if (!r) return null;
      if (!r.token && !r.device_token) {
        ensure(!r.error && !r.refresh_token,'rejected');
        return null;
      }
      return readToken(region,r);
    },
    async renew(s) {
      const data=await call(sites[s.region][1]+'/api/v1/deviceToken/refresh',
        {json:{refresh_token:s.refresh}});
      ensure(token(data.refresh_token));
      return readToken(s.region,data,s);
    },
    async balance(s) {
      const r = valid(await signed(s,'/api/v2/quota/usage'));
      const rows=[r.userQuota,r.addOnQuota].filter(Boolean);
      ensure(rows.length);
      return rows.map(v=>({left:points(v.remaining),total:v.total==null?null:points(v.total),ends:null}));
    },
    async activity(s) {
      const r=valid(await signed(s,campaigns));
      ensure(Array.isArray(r.campaigns));
      let done=false;
      for(const item of r.campaigns) {
        if (item.actionType!=='CLAIM_BENEFIT' || (item.benefit?.kind && item.benefit.kind!=='CREDITS')) continue;
        const start=millis(item.startAt),end=millis(item.endAt);
        if ((item.startAt && !start) || (item.endAt && !end) || start>clock() || (end && end<=clock())) continue;
        const status=item.claimStatus?.status || item.claimStatus;
        if(status==='CLAIMED') done=true;
        if(status==='CLAIMABLE' && r.claimable!==false && r.showCampaign!==false) {
          ensure(/^[\w-]{1,128}$/.test(String(item.campaignId || '')));
          return {active:true,done:false,target:String(item.campaignId),end};
        }
      }
      return {active:done,done};
    },
    async claim(s,status) {
      ensure(/^[\w-]{1,128}$/.test(status.target || '') && (!status.end || status.end>clock()),'inactive');
      const r=valid(await signed(s,campaigns+'/'+status.target+'/claim',true));
      ensure(r.status==='CLAIMED','unknown');
      return r.replayed || r.benefit?.amount==null ? null : points(r.benefit.amount);
    }
  };
}

const authBase='https://account.minimax.cn/oauth2/';
const agentBase='https://agent.minimax.cn/minimax-cloud/api/v1/';
const client='mcode-public';
const scope='agent.default';
const audience='agent-backend';
export function minimax(call,clock) {
  function readToken(r,prev) {
    ensure(!r.token_type || String(r.token_type).toLowerCase()==='bearer');
    ensure(!r.scope || String(r.scope).split(/\s+/).includes(scope));
    ensure(Number.isSafeInteger(Number(r.expires_in)) && Number(r.expires_in)>0);
    return session('minimax',{access:r.access_token,refresh:r.refresh_token||prev?.refresh,
      expires:clock()+Number(r.expires_in)*1000},clock(),prev);
  }
  async function credits(s,path,post=false) {
    const top=valid(await call(agentBase+path,{headers:bearer(s),json:post?{}:undefined}));
    const body=top.data && typeof top.data==='object'?valid(top.data):top;
    for(const obj of [body,top]) if(obj.base_resp) ensure(Number(obj.base_resp.status_code)===0,'rejected');
    return body;
  }
  return {
    async start() {
      const {verifier,challenge}=pkce();
      const r=await call(authBase+'device/code',{oauth:true, form:{client_id:client,scope,audience,
        code_challenge:challenge,code_challenge_method:'S256'}});
      const uri=r.verification_uri_complete || r.verification_uri || r.verification_url;
      ensure(URL.canParse(uri) && token(r.device_code));
      const url=new URL(uri);
      ensure(['https://account.minimax.cn','https://agent.minimax.cn','https://www.minimax.cn'].includes(url.origin)
        && !url.username && !url.password);
      const ttl=Number(r.expires_in), interval=Number(r.interval||5);
      ensure(Number.isSafeInteger(ttl)&&ttl>0&&Number.isSafeInteger(interval)&&interval>0);
      ensure(!r.user_code || /^[a-z0-9-]{3,32}$/i.test(r.user_code));
      return {url:url.href, state:{verifier,device:r.device_code},userCode:r.user_code||'',
        interval:Math.max(interval,5)*1000,ttl:Math.min(ttl,900)*1000};
    },
    async poll(region,state) {
      const data=await call(authBase+'token',{oauth:true,form:{grant_type:'urn:ietf:params:oauth:grant-type:device_code',
        client_id:client,device_code:state.device,code_verifier:state.verifier}});
      return readToken(data);
    },
    async renew(s) {
      const data=await call(authBase+'token',{oauth:true,form:{grant_type:'refresh_token',client_id:client,
        scope,audience,refresh_token:s.refresh}});
      return readToken(data,s);
    },
    async balance(s) {
      const r=await credits(s,'credit/details');
      ensure(Array.isArray(r.details) && r.details.length<=500);
      return r.details.map(v=>({left:points(v.remaining_amount),total:null,ends:millis(v.expire_time)||null}));
    },
    // The idempotent claim returns a receipt. The manager persists a one-attempt-per-day guard first.
    async activity() {return {active:true,done:false};},
    async claim(s) {
      const r=await credits(s,'signin/claim?timezone_id=Asia%2FShanghai',true);
      if (Number(r.claim_result)===2) return null;
      ensure(Number(r.claim_result)===1,'unknown');
      return r.points==null?null:points(r.points);
    }
  };
}
