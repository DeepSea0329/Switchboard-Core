// User-supplied authorization only. Never inspect other apps, web profiles or local session files.
import {bearer,ensure,millis,points,session,token,valid} from './transport.mjs';

const raccoonBase='https://xiaohuanxiong.com/api/web/';
export function raccoon(call,clock) {
  async function exchange(refresh,previous) {
    ensure(token(refresh),'input');
    const r=valid(await call(raccoonBase+'auth/v1/refresh',{json:{refresh_token:refresh}}));
    const data=r.data;
    ensure(token(data?.access_token),'auth');
    const expires=millis(data.expires_at) || (data.expires_in ? clock()+Number(data.expires_in)*1000:0);
    return session('raccoon',{access:data.access_token,refresh:data.refresh_token||refresh,expires},clock(),previous);
  }
  async function read(s,path) {
    const r=valid(await call(raccoonBase+path,{headers:bearer(s)}));
    ensure(Number(r.code)===0 && r.data);
    return r.data;
  }
  return {
    authorize: value=>exchange(value),
    renew: s=>exchange(s.refresh,s),
    async balance(s) {
      const data=await read(s,'points/v1/balance');
      const total=points(data.available_points);
      const values=['daily_points','monthly_points','reward_points','topup_points'].map(k=>data[k]);
      const breakdown=values.map(v=>points(v??0));
      if(breakdown.some(Boolean) && breakdown.reduce((a,b)=>a+b,0)===total) {
        return breakdown.map((left,i)=>({left,total:null,ends:null,kind:['每日','每月','奖励','充值'][i]})).filter(x=>x.left);
      }
      return [{left:total,total:null,ends:null}];
    },
    // Loading the provider's office settings can itself grant daily points. Do it only as a claim.
    async activity() { return {active:true,done:false}; },
    async claim(s) {
      const data=await read(s,'office/v3/setting_info');
      ensure(data.available_points!=null || Array.isArray(data.point_grant_popups),'unknown');
      const rows=data.point_grant_popups||[];
      ensure(Array.isArray(rows),'unknown');
      return rows.filter(p=>p.source==='daily').reduce((sum,p)=>sum+points(p.points),0) || null;
    }
  };
}

const workspace='https://loomy.xunfei.cn/api/workspace/';
export function loomy(call,clock) {
  async function balance(s) {
    const r=valid(await call('https://loomyad.xunfei.cn/api/v1/points/records',
      {headers:{...bearer(s),token:s.access}}));
    const data=r.data||{};
    const base=data.balance??r.balance??r.points??data.currentBalance??data.remainPoints??data.totalPoints;
    ensure(base!=null || data.dailyBalance!=null || data.availableBalance!=null);
    const rows=[];
    if (base!=null) rows.push({kind:'常规',left:points(base),total:null,ends:null});
    if (data.dailyBalance!=null) rows.push({kind:'每日',left:points(data.dailyBalance),total:null,ends:null});
    if(data.availableBalance!=null && (!rows.length || rows.reduce((n,p)=>n+p.left,0)!==points(data.availableBalance)))
      return [{left:points(data.availableBalance),total:null,ends:null}];
    return rows;
  }
  async function daily(s,day) {
    const r=await call(workspace+(day?'points/daily-check-in':'auth/points-summary'),{
      headers:{token:s.access},json:day?{businessDate:day}:undefined});
    ensure(r.success===true,'rejected');
    const rec=r.data?.dailyCheckIn;
    ensure(['available','claimed','inactive'].includes(rec?.status));
    return rec;
  }
  return {
    async authorize(value) {
      ensure(token(value),'input');
      const s=session('loomy',{access:value},clock());
      await balance(s); // A supplied session must be accepted by its provider before saving.
      return s;
    },
    balance,
    async activity(s) {
      const rec=await daily(s);
      if (rec.status==='inactive') return {active:false,done:false};
      const day = new Date(clock()+8*3600000).toISOString().slice(0,10);
      ensure(rec.businessDate===day,'retry');
      return {active:true,done:rec.status==='claimed',day};
    },
    async claim(s,status) {
      const rec=await daily(s,status.day);
      ensure(rec.status==='claimed' && rec.businessDate===status.day,'unknown');
      return rec.amount==null?null:points(rec.amount);
    }
  };
}
