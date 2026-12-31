// Loopback-only target for the synthetic gateway and failover tests.
import {rootURL,prices,safeRoute} from "./legacy/wildwork.mjs";
export function fixture(){
  const base=rootURL(process.env.SWITCHBOARD_TEST_UPSTREAM);
  if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(base)||new URL(base).port==="7863")throw Error("invalid test endpoint");
  const home=process.env.SWITCHBOARD_TEST_RATES,headers={"content-type":"application/json",authorization:"Bearer fixture"};
  const get=async(path,signal)=>{
    const timeout=AbortSignal.timeout(6000);
    const r=await fetch(base+path,{headers,redirect:"error",signal:signal?AbortSignal.any([timeout,signal]):timeout});
    if(!r.ok)throw Error("HTTP "+r.status);
    return r.json();
  };
  async function catalog(){
    const [state,usage,models]=await Promise.all([
      get("/api/state").catch(()=>({})),get("/api/usage").catch(()=>({token:{}})),get("/v1/models").catch(()=>({}))]);
    const rates=new Map(),table=home?prices(home,rates):null;
    const free=new Set((models.data||[]).map(m=>m.id).filter(key=>home?safeRoute(key,state,table):/[-:]free$/i.test(key)));
    return {state,usage,models,rates,free,management:null};
  }
  async function dispatch(payload,signal){
    if(home&&!safeRoute(payload.model,await get("/api/state",signal),prices(home)))throw Error("费率已变化");
    return fetch(base+"/v1/chat/completions",{method:"POST",headers,body:JSON.stringify(payload),redirect:"error",signal});
  }
  return {catalog,dispatch,port:+new URL(base).port,usage:()=>get("/api/usage").catch(()=>({}))};
}
