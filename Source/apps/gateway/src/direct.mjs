import {accountStore,validModel,providerURL} from "./providers.mjs";

const kilo="https://ai-gateway.kilo.ai/api/v1";
const zen="https://opencode.ai/zen/v1";
const zenPrices="https://models.dev/api.json";
const suffix=/(?:[-:/]free)$/i;
const zero=x=>typeof x==="number"?x===0:typeof x==="string"&&/^0(?:\.0+)?$/.test(x);
function freePrice(p,keys=["prompt","completion"]){
  return !!p && keys.every(k=>zero(p[k])) && Object.values(p).every(zero);
}
const headers=key=>({"content-type":"application/json",...(key?{authorization:"Bearer "+key}:{})});
const rawModel=id=>id.slice(id.indexOf("/")+1);
const safeFields=new Set(["messages","max_tokens","max_completion_tokens","temperature","top_p","stop","stream","tools","tool_choice","parallel_tool_calls","response_format","frequency_penalty","presence_penalty","seed","reasoning_effort"]);
function clean(payload){
  const body=Object.fromEntries(Object.entries(payload).filter(([key])=>safeFields.has(key)));
  body.model=rawModel(payload.model);
  if(body.stream)body.stream_options={include_usage:true};
  if(body.tools?.some?.(tool=>tool?.type!=="function"))throw Error("仅支持函数工具。");
  return body;
}

export function directProviders({data,port,fetcher=fetch,changed,run}){
  let accounts;
  try {accounts=accountStore({data,port,fetcher,changed,run})}
  catch {
    // A damaged account store must never be overwritten or take anonymous
    // models offline. It stays read-only until repaired and restarted.
    const problem="渠道文件无法读取，已保留原文件并暂停自定义渠道。修复后请重启 Switchboard。";
    console.error(problem);
    const unavailable=()=>{throw Object.assign(Error(problem),{status:503})};
    accounts={problem,accountChat:unavailable,manage:unavailable,accountModels:()=>[],channels:()=>[],
      snapshot:()=>({state:{accounts:[],custom_channels:[]},management:null}),
      usage:()=>({credit:{entries:[]}}),housekeeping:async()=>{}};
  }
  let publicList=[],routes=new Map(),expires=0,request=null,issues=[];
  const get=async(url,key)=>{
    const r=await fetcher(url,{headers:headers(key),signal:AbortSignal.timeout(8000),redirect:"error"});
    if(!r.ok){await r.body?.cancel();throw Error("HTTP "+r.status)}
    const bytes=[];let n=0;
    for await (const b of r.body){
      n+=b.byteLength;
      if(n>16*1024*1024)throw Error("模型目录过大");
      bytes.push(b);
    }
    return JSON.parse(Buffer.concat(bytes).toString("utf8"));
  };
  async function refresh(){
    const [a,b,c]=await Promise.allSettled([get(kilo+"/models"),get(zen+"/models"),get(zenPrices)]);
    const models=[],allowed=new Map(),problems=[],seen=new Set();
    function permit(id,route,eligible){
      if(seen.has(id)||!eligible)allowed.delete(id);
      else allowed.set(id,route);
      seen.add(id);
    }
    const kiloRows=a.value?.data,zenRows=b.value?.data,prices=c.value?.opencode?.models;
    if(!Array.isArray(kiloRows))problems.push("Kilo 目录暂不可用");
    if(!Array.isArray(zenRows)||!prices)problems.push("OpenCode Zen 目录或价格暂不可用");
    for(const m of Array.isArray(kiloRows)?kiloRows:[]){
      if(!validModel(m?.id)||!suffix.test(m.id)||m.id==="kilo-auto/free")continue;
      const id="kilo/"+m.id;
      models.push({id,architecture:m.architecture,context_length:m.context_length,supports_tools:m.supported_parameters?.includes("tools")===true});
      permit(id,{base:kilo},freePrice(m.pricing));
    }
    for(const m of Array.isArray(zenRows)?zenRows:[]){
      if(!validModel(m?.id)||!suffix.test(m.id))continue;
      const id="oczen/"+m.id,meta=prices?.[m.id];
      models.push({id,supports_tools:meta?.tool_call===true,architecture:{input_modalities:meta?.modalities?.input||["text"]},context_length:meta?.limit?.context});
      permit(id,{base:zen,key:"public"},freePrice(meta?.cost,["input","output"])&&(!m.pricing||freePrice(m.pricing)));
    }
    models.sort((x,y)=>Number(y.id==="kilo/upstage/solar-mini-4-5-free")-Number(x.id==="kilo/upstage/solar-mini-4-5-free"));
    publicList=models;routes=allowed;issues=problems;
    expires=Date.now()+(problems.length||!routes.size?30000:300000);
  }
  async function ensure(force=false){
    if(request)return request;
    if(!force&&Date.now()<expires)return;
    request=refresh().finally(()=>{request=null});
    await request;
  }
  // An explicitly added API can opt in only by advertising actual prices.
  // Unknown rates, missing rows and user-supplied names never unlock calls.
  const customCache=new WeakMap();
  async function customRates(c,force=false){
    const old=customCache.get(c);
    if(!force&&old?.expires>Date.now())return old.free;
    const key=await accounts.customKey(c);
    providerURL({base:c.base_url,key},port());
    const list=await get(c.base_url+"/models",key);
    const seen=new Set(), free=new Set();
    for(const m of list.data||[]){
      if(!validModel(m?.id))continue;
      if(!seen.has(m.id)&&freePrice(m.pricing))free.add(m.id);
      else free.delete(m.id);
      seen.add(m.id);
    }
    customCache.set(c,{expires:Date.now()+300000,free});
    return free;
  }
  async function catalog(force=false){
    const custom=accounts.channels();
    const [,customPrices]=await Promise.all([ensure(force),Promise.all(custom.map(c=>customRates(c,force).catch(()=>new Set())))]);
    const data=[...publicList],free=new Set(routes.keys()),rates=new Map();
    custom.forEach((c,i)=>{
      for(const row of c.models){
        const id=c.name+"/"+row.id;
        data.push({id});
        if(customPrices[i].has(row.id))free.add(id);
      }
    });
    for(const id of free)rates.set(id,0);
    return {...accounts.snapshot(),usage:accounts.usage(),models:{data},free,rates,issues:accounts.problem?[accounts.problem,...issues]:issues};
  }
  async function dispatch(payload,signal){
    const key=payload.model,body=clean(payload);
    await ensure();
    let route=routes.get(key);
    if(!route){
      const c=accounts.channels().find(c=>c.name===key.split("/")[0]);
      if(!c)throw Error("未找到可用渠道");
      if(!c.models.some(m=>m.id===body.model)||!(await customRates(c,true)).has(body.model))throw Error("自定义模型未通过实时零价核验");
      route={base:c.base_url,key:await accounts.customKey(c)};
    }
    return fetcher(route.base+"/chat/completions",{method:"POST",redirect:"error",signal,
      headers:headers(route.key),body:JSON.stringify(body)});
  }
  return {catalog,dispatch,manage:accounts.manage,usage:accounts.usage};
}

export function liveModels(data, history) {
  const usage = new Map(history.map(row => [row.channel + "/" + row.model, row]));
  const unique = new Map();
  for (const item of data) {
    const key = item?.id;
    if (typeof key !== "string" || !/^[^/\s]+\/\S+$/.test(key)) continue;
    const slash = key.indexOf("/");
    unique.set(key, { ...usage.get(key), channel: key.slice(0, slash), model: key.slice(slash + 1), live: item });
  }
  return [...unique.values()];
}

export function capabilities(live, fallback) {
  const input = live?.architecture?.input_modalities;
  return {
    ...fallback,
    tools: typeof live?.supports_tools === "boolean" ? live.supports_tools : fallback.tools,
    vision: Array.isArray(input) ? input.includes("image") : fallback.vision,
    contextLength: Number(live?.context_length) || null,
  };
}
