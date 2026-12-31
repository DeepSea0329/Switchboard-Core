import { createHash } from "node:crypto";

const noCheckin = new Set(["workbuddyai", "qwenwork", "oczen", "kilo", "zcode", "gemini", "cline", "comate", "chatgpt", "deepai"]);
const hhmm = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const invalid = (message, status = 400) => { throw Object.assign(Error(message), { status }); };
const conflict = () => invalid("本机配置已变化，请刷新后重试。", 409);
const hash = data => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const ref = a => a.group + ":" + a.uid;
const channelList = state => Array.isArray(state.custom_channels) ? state.custom_channels : [];

export function checkinInfo(a, state, now = new Date()) {
  const at = a.last_checkin_at || "";
  const day = [now.getMonth()+1, now.getDate()].map(n => String(n).padStart(2, "0")).join("-");
  const today = at.startsWith(day+" ") || at.startsWith(now.getFullYear()+"-"+day);
  const msg = String(a.last_checkin_msg || "");
  const supported = !noCheckin.has(a.group) && !channelList(state).some(c => c.name === a.group);
  const paused = !!a.checkin_disabled;
  const unavailable = !!(a.disabled || a.session_dead);
  const ok = a.last_checkin_ok === true && !/失败|无积分领取活动资格|无领取资格|无可用签到活动|上游还没有发放|无领取活动|http \d{3}|error|无法解析|未知状态/i.test(msg);
  const done = supported && today && ok;
  const ineligible = today && /无积分领取活动资格|无领取资格/.test(msg);
  const label = !supported ? "无签到活动" : a.disabled ? "账号已禁用" : a.session_dead ? "登录失效" :
    paused ? "已暂停" : done ? "今日已签" : !today ? "今日待签" :
    ineligible ? "暂无资格" :
    /上游还没有发放|无可用签到活动|无领取活动/.test(msg) ? "等待发放" : "签到未成功";
  return { supported, paused, ok, at, done, label, canCheckin: supported && !paused && !unavailable && !done && !ineligible };
}

export function localAction(req, port) {
  const host = req.headers.host;
  return ["127.0.0.1", "localhost", "[::1]"].some(h => host === h+":"+port)
    && req.headers.origin === "http://"+host
    && (!req.headers["sec-fetch-site"] || req.headers["sec-fetch-site"] === "same-origin")
    && req.headers["x-switchboard-action"] === "providers"
    && /^application\/json(?:;|$)/i.test(req.headers["content-type"] || "");
}

export function providerURL(body, port) {
  let url;
  try { url = new URL(body.base); } catch { invalid("请填写完整的 Base URL。"); }
  const loop = ["localhost","127.0.0.1","[::1]"].includes(url.hostname.replace(/\.$/,""));
  if ((url.protocol !== "https:" && !(loop && url.protocol === "http:")) || url.username || url.password ||
      url.search || url.hash || (loop && [port,7861,7863].includes(Number(url.port))) ||
      /\/(chat\/completions|responses|messages|models)\/?$/i.test(url.pathname))
    invalid("请填写 HTTPS 或本机 API 根地址，避免指向 已保留的本机端口 或完整请求路径。");
  if (typeof body.key !== "string" || body.key.length > 4096 || /[\r\n]/.test(body.key)) invalid("请检查密钥格式。");
  return url;
}

export const loginProviders = {
  workbuddy:"WorkBuddy", workbuddyai:"WorkBuddy 国际版", traework:"Trae",
  qodercn:"Qoder 国内", qodercom:"Qoder 国际", minimax:"MiniMax",
  loomy:"Loomy · 短信登录", raccoon:"小浣熊 · 刷新令牌"
};

// Only GET /models. The upstream combined provider probe can also send inference requests.
async function discover(body,port,fetcher) {
  const url = providerURL(body,port);
  url.pathname = url.pathname.replace(/\/+$/,"") + "/models";
  const headers = {accept:"application/json"};
  if (body.key.trim()) headers.authorization = "Bearer "+body.key.trim();
  let data;
  try {
    const r = await fetcher(url.href,{method:"GET",headers,redirect:"error",signal:AbortSignal.timeout(12000)});
    if (!r.ok) { await r.body?.cancel(); invalid("读取模型失败（HTTP "+r.status+"），请核对地址和密钥。",502); }
    let bytes = 0;
    const chunks = [];
    for await (const chunk of r.body) {
      bytes += chunk.byteLength;
      if (bytes > 4*1024*1024) invalid("目录过大，请手动填写模型 ID。",502);
      chunks.push(chunk);
    }
    data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch(e) {
    if (e.status === 502) throw e;
    invalid("无法读取模型列表，请核对 Base URL 或手动填写 ID。",502);
  }
  const entries = Array.isArray(data) ? data : data?.data;
  const models = [...new Set((Array.isArray(entries) ? entries : []).map(v=>typeof v === "string" ? v : v?.id)
    .filter(validModel))].sort();
  if (!models.length) invalid("服务商未返回可识别的模型，请手动填写 ID。",422);
  return { models };
}
export function validModel(id) {
  return typeof id === "string" && /^[a-zA-Z0-9][\w.:/@+-]{0,199}$/.test(id) && !id.includes("..") && !id.endsWith("/");
}

function prepareModels(body, state, port) {
  const channels = state.custom_channels;
  if (!Array.isArray(channels) || hash(channels) !== body.revision) conflict();
  const name = String(body.name || "").trim().toLowerCase();
  if (!/^[a-z0-9_-]{1,64}$/.test(name)) invalid("渠道标识只能包含英文字母、数字、下划线和短横线。");
  if (["constructor","__proto__","prototype"].includes(name)) invalid("请更换渠道标识。");
  const current = channels.find(c => c.name === name);
  if (body.existing !== Boolean(current)) conflict();
  if (!Array.isArray(body.models) || !body.models.length || body.models.length > 100 ||
      body.models.some(id => !validModel(id)))
    invalid("请填写有效的模型 ID，每行一个，最多 100 个。");
  const have = new Set((current?.models ?? []).map(m => typeof m === "string" ? m : m.id));
  const add = [...new Set(body.models)].filter(id => !have.has(id));
  if (!add.length) invalid("这些模型已在该渠道中。", 409);
  let channel = current;
  if (!current) {
    if (Object.hasOwn(loginProviders,name) || noCheckin.has(name) || name === "traecode" || state.accounts.some(a => a.group === name))
      invalid("渠道标识与内置平台重复，请另取一个。");
    const url = providerURL(body,port);
    channel = { name, base_url:url.href.replace(/\/+$/, ""), api_key:body.key.trim(), models:[] };
  }
  const updated = { ...channel, models:[...(channel.models ?? []), ...add.map(id => ({id}))] };
  const next = current ? channels.map(c => c === current ? updated : c) : [...channels,updated];
  return { payload:{channels:next,renames:[]}, name, add };
}

import {mkdirSync,readFileSync,writeFileSync,renameSync,unlinkSync} from "node:fs";
import {randomUUID} from "node:crypto";
import {join} from "node:path";
import {worker,installed} from "./account-worker.mjs";

// Windows can briefly deny replacement while a reader holds the file. Keep
// the synchronous, atomic commit and never unlink the previous store. The
// delay is bounded to 100 ms, and is only paid on a sharing error.
const retryWait=new Int32Array(new SharedArrayBuffer(4));
export function replaceAccountFile(tmp,file,rename=renameSync){
  const delays=[4,8,16,32,40];
  for(let attempt=0;;attempt++){
    try{return rename(tmp,file)}
    catch(error){
      if(process.platform!=="win32"||attempt>=delays.length||!["EPERM","EBUSY","EACCES"].includes(error.code))throw error;
      Atomics.wait(retryWait,0,0,delays[attempt]);
    }
  }
}

// Switchboard Core manages API channels only. Refuse to migrate a private
// installation's profile, even if both installations use the same data root.
export function accountStore({data, port, run=worker, fetcher=fetch, changed=()=>{}}) {
  const dir=join(data,"clients"), file=join(dir,"providers.json");
  mkdirSync(dir,{recursive:true});
  let db={version:1, accounts:[], custom_channels:[]};
  try {
    const v=JSON.parse(readFileSync(file,"utf8"));
    if (v.version!==1 || !Array.isArray(v.accounts) || v.accounts.length ||
        !Array.isArray(v.custom_channels) ||
        v.custom_channels.some(c=> !c || !/^[a-z0-9_-]{1,64}$/.test(c.name) ||
          ["constructor","__proto__","prototype","traecode"].includes(c.name) ||
          noCheckin.has(c.name) || Object.hasOwn(loginProviders,c.name) ||
          Object.hasOwn(c,"api_key") || typeof c.base_url!=="string" ||
          !Array.isArray(c.models) || !c.models.every(m=>validModel(m?.id)) ||
          (Object.hasOwn(c,"sealed") && typeof c.sealed!=="string")) ||
        new Set(v.custom_channels.map(c=>c.name)).size!==v.custom_channels.length) throw Error();
    db=v;
  } catch(e) {
    if (e.code!=="ENOENT") throw Error("渠道配置无法读取。请为 Core 使用独立的数据目录。");
  }
  const snapshot=()=>({
    state:{accounts:[],custom_channels:db.custom_channels.map(c=>({name:c.name}))},
    management:{component:false,keys:run!==worker || installed(),revision:hash(db.custom_channels),
      channels:db.custom_channels.map(c=>({name:c.name,count:c.models.length}))}
  });
  function commit(channels) {
    const next={...db,custom_channels:channels};
    const tmp=file+"."+randomUUID()+".tmp";
    writeFileSync(tmp,JSON.stringify(next),{flag:"wx",mode:0o600,flush:true});
    try { replaceAccountFile(tmp,file); }
    catch(error) { try { unlinkSync(tmp); } catch {} throw error; }
    db=next;
    changed();
  }
  let writing=false;
  async function manage(body) {
    if(!body || typeof body!=="object") invalid("请求无效。");
    if(body.action==="discover") return discover(body,port(),fetcher);
    if(!["addModels","removeChannel"].includes(body.action)) invalid("Core 仅管理 API 渠道。",403);
    if(writing || body.revision!==hash(db.custom_channels)) conflict();
    if(body.action==="removeChannel") {
      const channels=db.custom_channels.filter(c=>c.name!==body.name);
      if(channels.length===db.custom_channels.length) conflict();
      commit(channels);
      return {message:"已移除该自定义渠道和本地密钥。"};
    }
    writing=true;
    try {
      const {payload,name,add}=prepareModels(body,db,port());
      const channel=payload.channels.find(c=>c.name===name);
      const key=channel.api_key;
      delete channel.api_key;
      if(key) {
        if(run===worker && !installed()) invalid("请先运行 Source/apps/keys/build.ps1 构建 Windows 密钥组件。",503);
        const v=await run({op:"protect",group:name+"|"+channel.base_url,key});
        if(!v.ok || !v.sealed) invalid("密钥保存失败。",500);
        channel.sealed=v.sealed;
      }
      commit(payload.channels);
      return {added:add.map(id=>name+"/"+id),message:"已添加 "+add.length+" 个模型"};
    } finally { writing=false; }
  }
  async function customKey(c) {
    if(!c.sealed) return "";
    const r=await run({op:"unprotect",group:c.name+"|"+c.base_url,sealed:c.sealed});
    if(!r.ok || !r.key) throw Error("无法解密渠道密钥");
    return r.key;
  }
  return {snapshot,manage,customKey,channels:()=>db.custom_channels,
    usage:()=>({credit:{entries:[]},token:{}})};
}
