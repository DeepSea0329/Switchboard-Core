import { node, button, modal, icon } from "./clients.js";

const actions = (...items) => node("div","ww-actions",...items);
const note = text => node("div","note",text);
const models = cat => cat.entries.filter(e => !e.placeholder);
const local = context => ["127.0.0.1","localhost","[::1]"].includes(location.hostname) &&
  context.state.cat.source.mode==="standalone";

async function sync(context) {
  const before = context.state.cat;
  await context.reload(true);
  const cat = context.state.cat;
  if (cat === before || !cat.source.online) throw Error("未能同步模型，请检查服务商连接。");
  const seen = new Set(models(before).map(e => e.key));
  const entries = models(cat);
  const added = entries.filter(m => !seen.has(m.key));
  return "已同步 "+entries.length+" 个模型，新增 "+added.length+" 个，已核实零价 "+entries.filter(context.ready).length+" 个";
}

let busy = false;
async function manage(context, body) {
  if (busy) throw Error("请等待当前操作完成。");
  busy = true;
  try {
    const response = await fetch("/api/providers",{
      method:"POST",redirect:"error",cache:"no-store",
      headers:{"content-type":"application/json","x-switchboard-action":"providers","x-sb-admin":await context.adminToken()},
      body:JSON.stringify(body)
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.error?.message || result.error || "操作未成功，请刷新。");
    return result;
  } catch (e) {
    if (e instanceof TypeError || e instanceof SyntaxError) throw Error("连接中断，请刷新确认结果，避免重复提交。");
    throw e;
  } finally {
    try { await context.reload(["sync","addModels","removeChannel"].includes(body.action)); } finally { busy = false; }
  }
}

function task(label, run, cls="btn", glyph, report) {
  const b = button(label,async () => {
    if (b.disabled) return;
    const original = [...(b.childNodes || b.children)];
    b.disabled = true;
    b.textContent = "处理中…";
    try { await run(); }
    catch(e) { report(e.message); }
    finally { b.disabled = false; b.replaceChildren(...original); }
  },cls,glyph);
  return b;
}

function modelChoices(list,ids) {
  const results=node("div","ww-picks");
  const search=input("搜索 "+list.length+" 个模型","search");
  const count=node("small","note");
  const read=()=>new Set(ids.value.split(/[\n,，]+/).map(t=>t.trim()).filter(Boolean));
  const update=()=>{
    const selected=read();
    count.textContent="已选 "+selected.size+" 个 · 每次最多保存 100 个";
    results.replaceChildren();
    const matches=list.filter(id=>id.toLowerCase().includes(search.value.trim().toLowerCase()));
    for (const id of matches.slice(0,300)) {
      const check=node("input","");
      check.type="checkbox";check.checked=selected.has(id);
      check.onchange=()=>{
        const next=read();
        if(check.checked)next.add(id);else next.delete(id);
        ids.value=[...next].join("\n");
        count.textContent="已选 "+next.size+" 个 · 每次最多保存 100 个";
      };
      results.append(node("label","",check,node("span","",id)));
    }
    if(!matches.length) results.append(note("没有匹配结果。"));
    if(matches.length>300) results.append(note("仅展示前 300 个，搜索可缩小范围。"));
  };
  search.oninput=ids.oninput=update;
  update();
  return node("div","ww-form",search,results,count);
}

function field(label, input) {
  return node("label","ww-field",node("span","",label),input);
}
function input(placeholder, type="text") {
  const i = node("input","input");
  i.type = type; i.placeholder = placeholder;
  i.autocomplete = "off"; i.spellcheck = false;
  return i;
}

function channelManager(context) {
  const {cat} = context.state;
  const d=modal("管理渠道","查看各渠道的模型和零价数量。实际额度以平台回执为准。自定义 API 可直接追加模型。");
  const groups=new Map();
  for(const c of cat.management.channels) groups.set(c.name,{custom:true,total:0,free:0});
  for(const m of models(cat)) {
    const row=groups.get(m.provider)??{total:0,free:0};
    if(m.coolUntil)row.coolUntil=m.coolUntil;
    row.total++;
    if(context.ready(m)) row.free++;
    groups.set(m.provider,row);
  }
  const list=node("div","ww-ledger");
  for(const [name,row] of groups) {
    const controls=actions();
    if (row.custom) controls.append(button("追加模型",()=>{d.close();openModels(context,name);},"btn btn-mini"));
    if(row.custom)controls.append(task("移除",async()=>{
      if(!window.confirm("移除渠道 "+name+"、对应的模型配置和本地密钥？"))return;
      const result=await manage(context,{action:"removeChannel",name,revision:cat.management.revision});
      d.close();context.toast(result.message);
    },"btn btn-mini",null,context.toast));
    if (row.total) controls.append(button("查看模型",()=>{
      d.close();
      context.showModel(null,name+"/");
    },"btn btn-mini","next"));
    list.append(node("div","ww-source",
      node("div","",node("b","",name),note((row.custom?"自定义 API · ":"")+row.total+" 个模型 · "+row.free+" 个已核实零价"+(row.coolUntil?" · "+new Date(row.coolUntil).toLocaleString("zh-CN")+" 后重试":""))), controls));
  }
  if(!groups.size) list.append(note("暂未接入模型。"));
  d.append(list,node("div","modal-foot",
    button("添加模型",()=>{d.close();openModels(context);},"btn btn-primary","plus")));
  d.showModal();
}

export function openModels(context, preferred="") {
  const {cat} = context.state;
  const info = cat.management;
  const d = modal("添加模型","连接兼容 OpenAI 的 API，可读取列表或手动填写模型 ID。");
  const synced = node("div","ww-feedback");
  synced.setAttribute("role","status");
  const refresh = task("同步模型",async () => {
    synced.dataset.error = "false";
    synced.textContent = await sync(context);
  },"btn btn-mini","refresh",text => { synced.dataset.error = "true"; synced.textContent = text; });
  d.append(actions(refresh),synced);
  if (!local(context) || !info?.revision) {
    d.append(note("请从本机 Switchboard 打开渠道管理。"));
    d.showModal();
    return;
  }
  const source = node("select","input");
  const create = node("option","","新建自定义渠道");
  create.value = "";
  source.append(create);
  for (const entry of info.channels) {
    const opt = node("option","",entry.name+" · 已有 "+entry.count+" 个模型");
    opt.value = entry.name;
    source.append(opt);
  }
  const name = input("例如 myapi");
  const base = input("https://api.example.com/v1","url");
  const key = input("可选，Windows 加密保存","password");
  key.autocomplete = "new-password";
  if (!info.keys) { key.disabled=true; key.placeholder="需先构建 Windows 密钥组件"; }
  const ids = node("textarea","input");
  ids.rows = 3;
  ids.placeholder = "每行一个，填写服务商提供的原始模型 ID";
  ids.spellcheck = false;
  const choices = field("自定义 API",source);
  choices.hidden = !info.channels.length;
  const fields = node("div","ww-form ww-new",field("渠道标识",name),field("Base URL",base),field("API Key",key));
  const picks=node("div","ww-form ww-pickbox");
  const clearPicks=()=>{picks.replaceChildren();ids.oninput=null;};
  base.oninput=key.oninput=clearPicks;
  const discover=task("读取模型列表",async()=>{
    if(!base.value.trim()) throw Error("请先填写服务商的 Base URL。");
    msg.textContent="";
    const choice=base.value;
    base.disabled=key.disabled=source.disabled=true;
    try {
      const result=await manage(context,{action:"discover",base:choice.trim(),key:key.value});
      if (d.open) picks.replaceChildren(modelChoices(result.models,ids));
    } finally { base.disabled=source.disabled=false;key.disabled=!info.keys; }
  },"btn btn-mini","refresh",text=>msg.textContent=text);
  const lookup=actions(discover,note("只向所填地址请求 /models"));
  source.onchange = () => {
    fields.hidden = lookup.hidden = !!source.value;
    key.value = "";ids.value = "";clearPicks();
  };
  const help = node("p","note","保存不会试跑。仅免费模式下，未核价的自定义模型会显示为「已锁定」。");
  const msg = node("span","failed");
  msg.setAttribute("role","alert");
  const save = task("保存并同步",async () => {
    msg.textContent = "";
    const list = ids.value.split(/[\n,，]+/).map(v=>v.trim()).filter(Boolean);
    if (!source.value && (!name.value.trim() || !base.value.trim())) throw Error("请填写渠道标识和 Base URL。");
    if (!list.length) throw Error("请至少填写一个模型 ID。");
    const body = {action:"addModels",existing:!!source.value,revision:info.revision,models:list,
      name:source.value || name.value.trim()};
    if (!source.value) Object.assign(body,{base:base.value.trim(),key:key.value});
    const result = await manage(context,body);
    key.value = "";
    d.close();
    const first = result.added.find(k => context.state.cat.entries.some(e => e.key === k));
    if (first) context.showModel(first,result.added.length>1 ? first.split('/')[0]+'/' : first);
    context.toast(result.message+(first ? "，已同步目录" : "，目录尚未更新，请稍后同步"));
  },"btn btn-primary",null,text=>msg.textContent=text);
  if (preferred) { source.value=preferred; source.onchange(); }
  d.classList.add("ww-editor");
  d.append(node("div","ww-form ww-separator",choices,fields,lookup,picks,field("模型 ID",ids)),help,
    node("div","modal-foot",msg,button("取消",()=>d.close()),save));
  d.addEventListener("close",()=>{ key.value = ""; });
  d.showModal();
}


export function renderProviders(box,context) {
  const {cat} = context.state, info=cat.management;
  const root=node("div","manager ww");
  box.append(root);
  const add=button("添加模型",context.addModels,"btn primary","plus");
  const refresh=task("同步模型",async()=>context.toast(await sync(context)),"btn","refresh",context.toast);
  const manageButton=button("管理渠道",()=>channelManager(context),"btn","models");
  manageButton.disabled=add.disabled=!info || !local(context);
  root.append(node("div","ww-head",node("div","",node("h2","","API 渠道"),
    note("只转发已核实为零价的模型。添加渠道时只读取模型目录。")),
    actions(refresh,manageButton,add)));
  if(cat.source.problem)root.append(note(cat.source.problem));
  if (!info || !local(context)) {
    root.append(note("请在本机打开控制台并检查渠道配置。"));
    return;
  }
  if(!info.keys)root.append(note("匿名渠道可用。如需保存 API Key，请先运行 Source/apps/keys/build.ps1。"));
  for(const c of cat.limited||[])root.append(note(c.provider+" 免费额度暂时用尽，自动路由会跳过该渠道。"));
  const entries=models(cat);
  const groups=new Map(info.channels.map(c=>[c.name,[]]));
  for(const m of entries) {
    if(!groups.has(m.provider))groups.set(m.provider,[]);
    groups.get(m.provider).push(m);
  }
  const list=node("div","ww-ledger");
  for(const [name,rows] of groups) {
    const free=rows.filter(context.ready).length;
    const view=button("查看模型",()=>context.showModel(null,name+"/"),"btn btn-mini","next");
    view.disabled=!rows.length;
    list.append(node("div","ww-source",node("div","",node("b","",name),
      note(rows.length+" 个模型 · "+free+" 个已核实零价")),view));
  }
  if(!groups.size)list.append(note("暂无可用的模型目录。请检查网络或添加自定义渠道。"));
  root.append(list);
}
