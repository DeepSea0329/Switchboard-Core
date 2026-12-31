// 仅管理网关的客户端入口。凭据和客户端默认配置不经此页面。
// 本地矢量插画。与侧栏图标复用同一枚路由标记。
const artwork = `<svg class="board-art" viewBox="0 0 540 210" aria-hidden="true">
  <defs>
    <pattern id="dots" width="20" height="10" patternUnits="userSpaceOnUse"><path d="M1 1h.1m10 5h.1" stroke="currentColor" stroke-linecap="round" stroke-width="1.45"/></pattern>
    <radialGradient id="fade"><stop offset="0.22" stop-color="white"/><stop offset="1" stop-color="white" stop-opacity="0"/></radialGradient>
    <mask id="halo"><ellipse cx="270" cy="107" rx="270" ry="106" fill="url(#fade)"/></mask>
    <linearGradient id="deck" x2=".65" y2="1"><stop stop-color="#fff"/><stop offset="1" stop-color="#f3f3f0"/></linearGradient>
    <linearGradient id="case"><stop stop-color="#ecece8"/><stop offset=".47" stop-color="#d4d6d5"/><stop offset=".52" stop-color="#b1b6b7"/><stop offset="1" stop-color="#d0d2d2"/></linearGradient>
    <linearGradient id="switch"><stop stop-color="#ff7235"/><stop offset=".46" stop-color="#ff5522"/><stop offset=".53" stop-color="#d83d0f"/><stop offset="1" stop-color="#f65b1a"/></linearGradient>
    <linearGradient id="cap" x2=".95" y2="1"><stop stop-color="#ff9d56"/><stop offset=".68" stop-color="#ff6526"/><stop offset="1" stop-color="#ff5216"/></linearGradient>
    <filter id="board-shadow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="5"/></filter>
    <g id="track" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">
      <path d="M188 104l-47-23H92L57 63 M192 114l-41 20H96l-39 19 M213 125l-78 39-45 0 M227 132l-89 44 M219 87l-67-33V35l-45-22 M200 96l-81-40H79 M185 110H92l-15 8H38"/>
      <path d="M240 75l-56-28m16 0-44-22 M237 138l-53 27v11l-25 13" stroke-dasharray="2 4"/>
      <g fill="var(--page)" stroke-width="1.45"><circle cx="57" cy="63" r="3"/><circle cx="57" cy="153" r="3"/><circle cx="90" cy="164" r="3"/><circle cx="138" cy="176" r="3"/><circle cx="79" cy="56" r="2.5"/><circle cx="38" cy="118" r="2.5"/><circle cx="184" cy="47" r="2.5"/></g>
    </g>
    <g id="module">
      <path d="M-29 2v9q0 2 3 4L-4 26q4 2 8 0l22-11q3-2 3-4V2" fill="#525763" opacity=".15" filter="url(#board-shadow)"/>
      <path d="M-29 0v9q0 2 3 4L-4 24q4 2 8 0l22-11q3-2 3-4V0" fill="url(#case)" stroke="#a4a7aa"/>
      <path d="M-4-14q4-2 8 0L26-3q6 3 0 6L4 14q-4 2-8 0L-26 3q-6-3 0-6Z" fill="url(#deck)" stroke="#b2b6b8"/>
      <path d="M-13-1 0-8l13 7L0 6Z" fill="currentColor"/><path d="M-13-1 0 6l13-7v3L0 9l-13-7Z" fill="currentColor" opacity=".65"/>
      <path d="M8 17l6-3m3-1 6-3" stroke="#83898a" stroke-width="2" stroke-linecap="round"/>
    </g>
    <path id="top" d="M-12-45q12-6 24 0l70 35q20 10 0 20L12 45q-12 6-24 0L-82 10q-20-10 0-20Z"/>
    <g id="slab">
      <path d="M-92 0v13q0 6 10 11l70 35q12 6 24 0l70-35q10-5 10-11V0" fill="url(#case)" stroke="#9fa5aa"/>
      <use href="#top" fill="url(#deck)" stroke="#a4a9ac" stroke-width="1.2"/>
      <path d="M-87 6q2 2 7 4l68 34q12 6 24 0L80 10" stroke="#fff" stroke-width="2" fill="none"/>
      <path d="M34 42l33-16" stroke="#727980" stroke-width="5" stroke-linecap="round" stroke-dasharray=".5 5.5"/>
    </g>
    <path id="star" d="M0-8Q1-1 7 0 1 1 0 8-1 1-7 0-1-1 0-8Z" fill="currentColor"/>
  </defs>
  <rect width="540" height="210" fill="url(#dots)" mask="url(#halo)" opacity=".7"/>
  <g class="traces"><use href="#track"/><use href="#track" transform="translate(540) scale(-1 1)"/></g>
  <g fill="none" stroke="#ff7941" stroke-width="1.75" stroke-linecap="round">
    <path d="M87 81h54l59 29M335 124l48-24h44l44-22M215 124l-80 40h-19M319 84l69-34V31"/>
    <path d="M199 108l-58-27H87M471 78l-44 22h-44l-48 24" stroke="#fff8e2" stroke-dasharray="4 144" class="pulse"/>
  </g>
  <g fill="#ff6a2f"><circle cx="87" cy="81" r="3.5"/><circle cx="116" cy="164" r="3.5"/><circle cx="471" cy="78" r="3.5"/><circle cx="388" cy="31" r="3.5"/></g>
  <use href="#module" transform="translate(139 69) scale(.82)" color="#ff712d"/>
  <use href="#module" transform="translate(410 135) scale(.76)" color="#fa712b"/>
  <use href="#module" transform="translate(142 128) scale(.59)" color="#78838c"/>
  <use href="#module" transform="translate(400 67) scale(.53)" color="#78838c"/>
  <g transform="translate(270 82)">
    <use href="#top" transform="translate(0 44)" fill="#3d4247" filter="url(#board-shadow)" opacity=".22"/>
    <use href="#slab" y="24"/>
    <use href="#top" transform="translate(0 19) scale(.965)" stroke="#757b83" stroke-width="5" fill="#7f8792"/>
    <use href="#slab"/>
    <path d="M-75 20l9 4.5m6 3 9 4.5" stroke="#868e94" stroke-width="4" stroke-linecap="round"/>
    <path d="M-38 38l1 .5m6 3 1 .5m6 3 1 .5" stroke="#fe5b1f" stroke-width="3.5" stroke-linecap="round"/>
    <path d="M-72 45l20 10m5 2.5 14 7" stroke="#778087" stroke-width="4" stroke-linecap="round"/>
    <use href="#top" transform="scale(.68)" fill="#e2e2de" stroke="#cbcbc9" stroke-width="1.8"/>
    <use href="#top" transform="translate(0 2) scale(.58)" fill="#c74e20" opacity=".36" filter="url(#board-shadow)"/>
    <path d="M-54-18V-3q0 4 6 7l41 21q7 3 14 0L48 4q6-3 6-7v-15" fill="url(#switch)" stroke="#eb511a" stroke-width="1.2"/>
    <use href="#top" transform="translate(0 -18) scale(.587)" fill="url(#cap)" stroke="#ffb987" stroke-width="2"/>
    <use href="#i-brand" width="24" height="24" transform="matrix(1.38 .69 -1.38 .69 0 -34.5)" color="#fff"/>
    <g fill="#a8aeb0"><circle cx="-74" cy="0" r="2"/><circle cx="74" cy="0" r="2"/><circle cy="37" r="2"/></g>
  </g>
  <g color="#ff7336"><use href="#star" transform="translate(212 33) scale(1.05)"/><use href="#star" x="345" y="161"/><use href="#star" transform="translate(362 59) scale(.65)"/></g>
  <path d="M90 126h8m-4-4v8M316 25h9m-4.5-4.5v9m29 143h6m-3-3v6m119-76h8m-4-4v8M174 157h6m-3-3v6" stroke="currentColor" stroke-width="1.5"/>
</svg>`;

const names = {
  "auto-free":"仅免费", "auto":"跟随全局策略", "auto-fast":"低延迟", "auto-quality":"优先能力",
  "auto-coding":"代码优先", "auto-reasoning":"推理优先", "auto-quota":"额度优先"
};
const icons = {
  codex:'<path d="m5 6 6 6-6 6m8 0h6" stroke="currentColor" stroke-width="2.35" stroke-linecap="round" stroke-linejoin="round" fill="none"/>',
  claude:'<path d="M12 1v22M1 12h22M4.2 4.2l15.6 15.6M19.8 4.2 4.2 19.8M1.8 8l20.4 8M8 22.2 16 1.8M8 1.8 16 22.2M22.2 8 1.8 16" stroke="currentColor" stroke-width="1.8"/>',
  opencode:'<path d="M4 3h16v18H4z" fill="none" stroke="currentColor" stroke-width="2.8"/><path d="M8 7h8v10H8z" opacity=".42" fill="currentColor"/>',
  dsh:'<path d="M2 9c4 3 7-4 12 0l3 2q2-5 6-5-1 3-3 5 2 0 3 2-2 1-4 0c-3 9-15 7-17-4Z" fill="currentColor"/><path d="M6 12h1" stroke="#3076df" stroke-linecap="round" stroke-width="2"/>',
};
export const addr = c => location.origin + c.path + (c.id === "claude" ? "" : "/v1");
export function node(tag, cls, text, ...children) {
  const n = document.createElement(tag);
  n.className = cls;
  if (text != null) n.append(text,...children);
  return n;
}
export function icon(name) {
  const i = node("span","tiny-icon");
  i.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-' + name + '"/></svg>';
  return i;
}
function brand(c) {
  const b = node("div","client-brand " + c.id);
  b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + icons[c.id] + '</svg>';
  return b;
}
export function button(label, fn, cls="btn", glyph) {
  const b = node("button",cls,label);
  if (glyph) b.prepend(icon(glyph));
  b.onclick = fn;
  return b;
}
function copy(text, label) {
  const b = button("", async () => {
    try {
      await navigator.clipboard.writeText(text);
      b.replaceChildren(icon("check"));
      b.title = "已复制";
      setTimeout(() => { b.replaceChildren(icon("copy")); b.title = label; },1700);
    } catch { b.title = "请手动复制"; }
  }, "icon-btn","copy");
  b.title = label;
  b.setAttribute("aria-label",label);
  return b;
}
export function modal(title, hint) {
  const d = node("dialog","client-modal");
  d.setAttribute("aria-label",title);
  const close = button("",()=> d.close(),"icon-btn","close");
  close.setAttribute("aria-label","关闭");
  d.append(node("div","modal-head",node("h2","",title),close),node("p","note",hint));
  document.body.append(d);
  d.onclose = () => d.remove();
  d.onclick = e => {
    const r = d.getBoundingClientRect();
    if (e.target === d && (e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom)) d.close();
  };
  return d;
}
function field(label, value) {
  return node("div","connect-field",node("div","row-name",label,copy(value,"复制"+label)),node("pre","",value));
}
function apiParams(c) {
  const base = addr(c);
  const anthropic = c.id === "claude";
  const path = anthropic ? "/v1/messages" : c.id === "codex" ? "/responses" : "/chat/completions";
  return {base, endpoint:base+path, anthropic};
}

export function guide(c) {
  const {base,endpoint,anthropic} = apiParams(c);
  const desc = anthropic
    ? "使用 Anthropic Messages。根地址填到 /claude 为止，客户端会自动追加 /v1/messages。"
    : "选择 OpenAI 兼容接口，使用 " + c.protocol + "。Base URL 填到 /v1 为止。";
  const d = modal(c.name+" · API 接入",desc);
  d.append(field(anthropic ? "Anthropic Base URL" : "Base URL",base),
    node("div","connect-pair",field("API Key · 本机占位","sb-local"),field("模型名","auto-free")),
    node("p","note","在原客户端保存一次即可。切换或撤回时保留模型名 auto-free，下一次请求就会使用新路由。"));
  const details = node("details","api-example");
  details.append(node("summary","","查看完整请求示例"));
  const body = c.id === "codex" ? {model:"auto-free",input:"你好",stream:true} :
    {model:"auto-free",max_tokens:128,messages:[{role:"user",content:"你好"}],stream:true};
  const auth = anthropic ? "x-api-key: sb-local\nanthropic-version: 2023-06-01" : "Authorization: Bearer sb-local";
  details.append(field("HTTP 请求", "POST " + endpoint + "\nContent-Type: application/json\n" + auth + "\n\n" + JSON.stringify(body,null,2)));
  const status = node("span","api-result","仅读取模型列表，不发送推理请求。");
  status.setAttribute("role","status");
  const test = button("检查接口",async () => {
    test.disabled = true;
    status.textContent = "正在读取模型列表…";
    status.removeAttribute("data-ok");
    try {
      const headers = anthropic ? {"x-api-key":"sb-local","anthropic-version":"2023-06-01"} : {authorization:"Bearer sb-local"};
      const res = await fetch(c.path+"/v1/models",{headers,redirect:"error",cache:"no-store",signal:AbortSignal.timeout(6000)});
      if (!res.ok) throw Error("HTTP " + res.status);
      if (!(await res.json()).data?.some(m=>m.id==="auto-free")) throw Error("缺少 auto-free");
      status.textContent = "接口可达，已找到 auto-free";
      status.dataset.ok = "1";
    } catch (error) {
      status.textContent = "检查失败 · " + error.message;
      status.dataset.ok = "0";
    } finally { test.disabled = false; }
  },"btn","link");
  d.append(details,node("div","api-test",status,test));
  d.showModal();
}
function activeRow(value) {
  const a = node("div","chosen-route",icon(names[value] ? "routing" : "chip"));
  const title = names[value] || value.substring(value.indexOf("/") + 1);
  a.append(node("strong","",title),node("code","",names[value] ? value : value.split("/")[0]));
  a.title = value;
  return a;
}
async function save(c, model, context, undo = false) {
  const response = await fetch("/api/client-routes", {
    method:"POST",headers:{"content-type":"application/json","x-switchboard-action":"route"},
    body:JSON.stringify({id:c.id,revision:c.revision,model,undo}),
  });
  const body = await response.json();
  if (!response.ok) throw Error(body.error?.message || body.error || "切换失败");
  await context.reload(true);
  context.toast(c.name + (undo ? " 已撤回切换" : " 已切换到 " + (names[model] || model)));
}
function rowList(d, content, action, confirmLabel = "确认切换") {
  const note = node("span","failed");
  note.setAttribute("role","status");
  const apply = button(confirmLabel, async () => {
    apply.disabled = true;
    try { await action(); d.close(); }
    catch (e) { note.textContent = e.message; apply.disabled = false; }
  },"btn btn-primary");
  d.append(content,node("div","modal-foot",note,button("取消",()=>d.close()),apply));
  d.showModal();
  return apply;
}
function switcher(c, context) {
  const {state:{cat,clients},ready} = context;
  const d = modal(c.name + " · 切换路由","只影响该客户端的专用入口，已经发出的请求不受影响。");
  const search = node("input","input route-query");
  search.type = "search";
  search.placeholder = "搜索策略、模型或渠道";
  search.setAttribute("aria-label",search.placeholder);
  const list = node("div","route-options");
  let selected = c.model;
  d.append(search);
  const apply = rowList(d,list,()=>save(c,selected,context));
  function showOptions() {
    const q = search.value.trim().toLowerCase();
    list.replaceChildren();
    for (const [title,keys] of [["自动路由",clients.modes],["指定免费模型",cat.entries.filter(ready).map(e=>e.key)]]) {
      const filtered = keys.filter(k => (k+(names[k] || "")).toLowerCase().includes(q));
      if (!filtered.length) continue;
      list.append(node("h3","",title));
      for (const key of filtered) {
        const b = button("",()=>{
          selected = key;
          for (const x of list.querySelectorAll("button")) x.setAttribute("aria-pressed",String(x === b));
          apply.disabled = key === c.model;
        },"route-option");
        b.setAttribute("aria-pressed",String(key === selected));
        b.append(activeRow(key));
        if (key === c.model) b.append(node("small","","当前"));
        b.append(icon("check"));
        list.append(b);
      }
    }
    if (!list.children.length) list.append(node("div","empty","没有匹配的可用路由"));
    list.scrollTop = 0;
    apply.disabled = true;
    selected = c.model;
  }
  search.oninput = () => { selected = c.model; showOptions(); };
  showOptions();
  search.focus();
}
export function assignModel(model, context) {
  const {clients} = context.state;
  const d = modal("指定客户端", "为选中的客户端固定使用 " + model + "。");
  const list = node("div","route-options");
  let selected;
  const apply = rowList(d,list,()=>save(selected,model,context));
  apply.disabled = true;
  for (const c of clients.clients) {
    const b = button("",()=>{
      selected = c;
      for (const x of list.querySelectorAll("button")) x.setAttribute("aria-pressed",String(x === b));
      apply.disabled = c.model === model;
    },"route-option");
    b.append(brand(c),node("strong","",c.name),node("small","",names[c.model] || c.model),icon("check"));
    b.disabled = c.model === model;
    list.append(b);
  }
}
export const wasCancelled = d => d?.upstream?.clientCancel === true || d?.upstream?.status === 499;
const resultName = d => wasCancelled(d) ? "已取消" : d.upstream?.ok ? "成功" : "失败";

function routeCard(c, context) {
  const { state, ready, ago } = context;
  const card = node("article","client-card");
  const recent = state.decisions.filter(d => d.clientRoute === c.id).sort((a,b) => Date.parse(b.at) - Date.parse(a.at))[0];
  const open = button("API 接入",()=>guide(c),"client-settings");
  open.append(icon("next"));
  open.setAttribute("aria-label",c.name+" API 接入");
  const name = node("div","client-name",node("h3","",c.name),node("small","",c.protocol));
  card.append(node("div","client-top",brand(c),name,open));
  const endpoint = node("code","",addr(c));
  endpoint.title = addr(c);
  card.append(node("div","client-endpoint",endpoint,copy(addr(c),"复制 "+c.name+" API 地址")));
  const choice = activeRow(c.model);
  const inactive = !names[c.model] && !state.cat.entries.some(e=>e.key===c.model && ready(e));
  const disabled = !state.clients.available || state.clients.broken;
  const swap = button("切换",()=>switcher(c, context),"btn switch-client");
  swap.setAttribute("aria-label","切换 "+c.name+" 路由");
  swap.disabled = disabled;
  card.append(node("div","client-selected",choice,swap));
  const status = disabled ? "入口已暂停" : inactive ? "指定模型不可用，请切换" :
    recent ? "最近请求 " + ago(recent.at) + " · " + resultName(recent) : "近期未收到专用请求";
  const source = node("small","client-recent",status);
  if (inactive || disabled) source.classList.add("failed");
  const footer = node("div","client-bottom",source);
  if (c.previous) {
    const undo = button("撤回切换",()=>{
      const d = modal("撤回 "+c.name+" 的切换","确认恢复到上一次的路由？");
      rowList(d,activeRow(c.previous),()=>save(c,null,context,true),"确认撤回");
    },"undo-route");
    undo.disabled = disabled;
    footer.append(undo);
  }
  card.append(footer);
  return card;
}

export function renderManager(box,context) {
  const {state, ready, navigate, ago} = context;
  const cat = state.cat;
  const scope = node("div","manager");
  const head = node("section","gateway-banner");
  const hero = node("div","gateway-info");
  const shield = node("span","gateway-guard",icon("shield"),cat.budget.freeLock ? "仅免费" : "预算模式");
  const url = location.origin+"/v1";
  const online = cat.source.online;
  const readyCount = cat.entries.filter(ready).length;
  hero.append(node("div","hero-title",node("h2","","通用 API"),shield),
    node("div","gateway-url",node("code","",url),copy(url,"复制通用 API 地址")),
    node("div","api-defaults",
      node("span","","API Key",node("code","","sb-local"),copy("sb-local","复制本机占位密钥")),
      node("span","","模型",node("code","","auto-free"),copy("auto-free","复制默认模型名"))),
    node("div","hero-stats",node("span","",node("i",online?"online":"offline"),online?"独立直连":"目录离线"),
      node("span","",readyCount+" 个模型已核实零价"),node("span","",new Set(cat.entries.filter(m=>!m.placeholder).map(m=>m.provider)).size+" 个 API 渠道")));
  hero.append(node("div","ww-actions ww-shortcuts",
    button("添加模型",context.addModels,"btn btn-mini","plus"),
    button("API 渠道",()=>navigate("providers"),"btn btn-mini","calendar")));
  const illustration = node("div","gateway-art");
  illustration.innerHTML = artwork;
  head.append(hero,illustration);
  scope.append(head);
  const guideButton = button("API 接入指南",()=>navigate("clients"),"text-link");
  guideButton.append(icon("next"));
  scope.append(node("div","section-head",node("h2","","客户端路由"),guideButton));
  scope.append(node("p","api-description","需要单独切换模型时，在客户端填入下方专用地址。密钥和模型名与通用 API 相同。"));
  const grid = node("div","client-grid");
  if (!state.clients?.clients) grid.append(node("p","failed","客户端配置未加载，请检查本机网关后刷新。"));
  else {
    if (state.clients.broken || !state.clients.available) scope.append(node("p","failed","专用入口不可用，请检查路由配置和免费限制。"));
    for (const c of state.clients.clients) grid.append(routeCard(c,context));
  }
  scope.append(grid);
  const view = button("全部记录",()=>navigate("activity"),"text-link");
  view.append(icon("next"));
  scope.append(node("div","section-head",node("h2","","最近调用"),view));
  const history = node("div","call-history");
  for (const d of state.decisions.filter(x=>x.kind==="request" && x.upstream).sort((a,b)=>Date.parse(b.at)-Date.parse(a.at)).slice(0,6)) {
    const model = node("span","call-model",d.chosen || d.model);
    model.title = d.chosen || d.model;
    const outcome = resultName(d);
    const status = node("span","pill",outcome);
    status.dataset.health = d.upstream.ok ? "HEALTHY" : wasCancelled(d) ? "UNKNOWN" : "UNAVAILABLE";
    history.append(node("div","call-row",node("b","",d.client),model,status,
      node("span","duration",d.upstream.ms == null ? "—" : d.upstream.ms.toLocaleString() + " ms"),
      node("span","",ago(d.at))));
  }
  if (!history.children.length) history.append(node("div","empty","客户端发起第一条请求后，在此查看路由结果。"));
  scope.append(history);
  box.append(scope);
}
