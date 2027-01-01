// Local authorization-code return only. Browser callbacks cannot supply account tokens or API origins.
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {ensure,millis,pkce,points,session,valid} from './transport.mjs';
import {Problem} from './workbuddy.mjs';

const page='https://www.trae.cn';
const client='en1oxy7wnw8j9n';
const api='https://api.trae.cn/trae/api/';
const oauth='https://api.trae.com.cn/cloudide/api/v3/trae/oauth/';
async function begin() {
  const {challenge,verifier}=pkce();
  const nonce=randomUUID();
  const route='/authorize/'+nonce;
  const state={verifier};
  const server=createServer({maxHeaderSize:16384,requestTimeout:10000,headersTimeout:8000},async(req,res)=>{
    function respond(status,text) {
      res.writeHead(status,{'content-type':'text/plain; charset=utf-8','cache-control':'no-store',
        'content-security-policy':"default-src 'none'; frame-ancestors 'none'",'referrer-policy':'no-referrer',
        'connection':'close'});
      res.end(text);
    }
    try {
      ensure(req.headers.host==='127.0.0.1:'+server.address().port && req.socket.remoteAddress==='127.0.0.1');
      const u=new URL(req.url,'http://127.0.0.1');
      ensure(u.pathname===route && !state.code && !state.closed);
      ensure(!req.headers.origin || req.headers.origin===page);
      const params=Object.fromEntries(u.searchParams);
      if (req.method==='POST') {
        ensure(req.headers.origin===page);
        const chunks=[];
        let length=0;
        for await(const chunk of req) {ensure((length+=chunk.length)<=8192);chunks.push(chunk);}
        const body=Buffer.concat(chunks).toString();
        const extra=req.headers['content-type']?.startsWith('application/json') ?
          JSON.parse(body) : Object.fromEntries(new URLSearchParams(body));
        for(const key of ['state','code','authCode','authCodeInfo']) if(extra[key])params[key]=extra[key];
      } else ensure(req.method==='GET');
      ensure((!params.state || params.state===nonce) && !state.closed && !state.code);
      let code=params.code||params.authCode||params.authCodeInfo;
      if(typeof code==='string' && code.startsWith('{')) code=JSON.parse(code);
      if(code && typeof code==='object') code=code.AuthCode||code.Result?.AuthCode||code.result?.AuthCode;
      ensure(typeof code==='string' && /^[\x21-\x7e]{4,4096}$/.test(code));
      state.code=code;
      respond(200,'已收到授权码。请返回 Switchboard 确认登录结果。');
      server.close();
    } catch { respond(400,'授权返回无效，请返回 Switchboard 重新登录。'); }
  });
  await new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(0,'127.0.0.1',resolve);
  });
  const close=()=>{
    clearTimeout(timer);
    state.closed=true;
    delete state.verifier;
    delete state.code;
    server.close();
    server.closeAllConnections();
  };
  const timer=setTimeout(close,300000);
  timer.unref();
  server.unref();
  const callback='http://127.0.0.1:'+server.address().port+route;
  const query=new URLSearchParams({client_id:client,auth_type:'local',auth_from:'solo',
    login_version:'1',login_channel:'native_ide',redirect:'0',auth_callback_url:callback,
    state:nonce,login_trace_id:randomUUID(),code_challenge:challenge,code_challenge_method:'S256'});
  return {state,close,url:page+'/authorization?'+query};
}

export function trae(call,clock) {
  function readToken(r,previous) {
    valid(r);
    const v=r.Result||r.result||r.data||r;
    const access=v.Token||v.AccessToken||v.access_token||v.accessToken;
    const duration=Number(v.TokenExpireDuration||0);
    const expires=millis(v.TokenExpireAt||v.ExpiresAt||v.expiresAt||v.tokenExpireAt) ||
      (duration>0?clock()+duration*(duration>1e9?1:1000):0);
    return session('traework',{access,expires,refresh:v.RefreshToken||v.refresh_token||v.refreshToken||previous?.refresh,
      uid:v.UserID?String(v.UserID):undefined},clock(),previous);
  }
  async function request(s,path,json={}) {
    const r=valid(await call(api+'v2/'+path,{headers:{Authorization:'Cloud-IDE-JWT '+s.access,
      'X-User-Region':'CN'},json}));
    return r.data?valid(r.data):r;
  }
  async function activity(s) {
    const r=await request(s,'ug/checkin_credits/status');
    ensure(typeof r.enable==='boolean' && (!r.enable || typeof r.checked_in==='boolean'));
    return {active:r.enable,done:r.checked_in===true};
  }
  return {
    start:begin,
    async poll(region,state) {
      if(state.closed) throw new Problem('expired');
      if(!state.code) return null;
      const code=state.code;
      delete state.code;
      const r=await call(api+'v3/oauth/ExchangeToken',{json:{
        ClientID:client,AuthCode:code,CodeVerifier:state.verifier,
        DeviceInfo:{DeviceName:'Switchboard Accounts',DeviceType:'PC',OSInfo:'windows',ClientVersion:'0.2'}
      }});
      return readToken(r);
    },
    async renew(s) {
      return readToken(await call(oauth+'ExchangeToken',{json:{ClientID:client,RefreshToken:s.refresh,UserID:''}}),s);
    },
    async balance(s) {
      const r=await request(s,'pay/web_user_ent_usage',{require_usage:true});
      const rows=r.user_entitlement_pack_list;
      ensure(Array.isArray(rows)&&rows.length<=500);
      return rows.filter(v=>v.entitlement_base_info?.available_endpoint!==1).map(v=>{
        const total=points(v.entitlement_base_info?.quota?.credits_limit);
        const used=points(v.usage?.credits_amount);
        return {left:Math.max(0,total-used),total,ends:millis(v.expire_time)||null};
      });
    },
    activity,
    async claim(s) {
      const r=await request(s,'ug/checkin_credits/claim');
      ensure((await activity(s)).done,'unknown');
      return r.credits==null?null:points(r.credits);
    }
  };
}
