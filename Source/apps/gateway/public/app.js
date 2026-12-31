import { renderManager, guide, assignModel, wasCancelled, addr } from "./clients.js";
import { renderProviders, openModels } from "./providers.js";
const $ = s => document.querySelector(s);
const el = (tag, cls, content, ...more) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (content != null) n.append(content, ...more);
  return n;
};
const fmtNum = (n) => (n == null ? "—" : n >= 1e6 ? (n / 1e6).toFixed(2) + "M" : n >= 1e3 ? (n / 1e3).toFixed(1) + "k" : String(Math.round(n)));
const pct = (v) => (v == null ? "—" : (v * 100).toFixed(1) + "%");
const ago = (iso) => {
  if (!iso) return "—";
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  return s < 60 ? Math.round(s) + "s前" : s < 3600 ? Math.round(s / 60) + "m前" : s < 86400 ? Math.round(s / 3600) + "h前" : Math.round(s / 86400) + "d前";
};

const STATE = { view: "manager", sel: null, q: "", cat: null, recent: [], decisions: [], clients: null, tier: "all", lastRoute: null, quotas: null };

function tierChip(t) { const c = el("span", "pill", t === "free" ? "免费" : t === "credit" ? "其他" : t); c.dataset.tier = t; return c; }
function healthChip(h) {
  const map = { HEALTHY: "正常", DEGRADED: "波动", UNAVAILABLE: "不可用", COOLDOWN: "冷却", UNKNOWN: "未采样" };
  const c = el("span", "pill", map[h] || h || "未采样");
  c.dataset.health = h || "UNKNOWN";
  return c;
}
function meter(label, value) {
  const m = el("div", "meter");
  const bar = el("span", "bar", el("i"));
  bar.firstChild.style.width = Math.min(100, Math.max(2, value ?? 0)) + "%";
  m.append(el("span", null, label), bar, el("b", null, value == null ? "UNKNOWN" : Math.round(value)));
  return m;
}
function kv(k, v) { const d = el("div", "kv"); d.append(el("span", null, k), el("b", null, v)); return d; }
async function copy(text, btn) {
  try { await navigator.clipboard.writeText(text); const o = btn.textContent; btn.textContent = "已复制"; setTimeout(() => (btn.textContent = o), 1200); }
  catch { btn.textContent = "复制失败"; }
}
async function remoteCard() {
  const wrap = el("div", "card");
  const head = el("div", "card-head");
  head.append(el("b", null, "远程访问"));
  wrap.append(head);
  let r = null;
  try { r = await fetch("/api/remote").then((x) => (x.ok ? x.json() : null)); } catch {}
  const on = !!r?.enabled;
  const note = on ? "已开启：非回环来源必须带 Authorization: Bearer <token>（token 从 " + (r.tokenEnv || "SWITCHBOARD_REMOTE_KEY") + " 读）" : "未开启（默认关闭）。开启后非回环来源必须带 Bearer token；公网 TLS 由外部反向代理终止。";
  wrap.append(el("small", "card-note", note));
  wrap.append(el("div", "note", "状态：" + (on ? "开启" : "关闭") + " · token " + (r?.hasToken ? "已配置" : "未配置")));
  return wrap;
}

function codeBlock(title, code, note) {
  const wrap = el("div", "card");
  const head = el("div", "card-head");
  head.append(el("b", null, title));
  const btn = el("button", "btn btn-mini", "复制");
  btn.onclick = () => copy(code, btn);
  head.append(btn);
  wrap.append(head);
  if (note) wrap.append(el("small", "card-note", note));
  wrap.append(el("pre", "code", code));
  return wrap;
}

/* ---------- 行 ---------- */
function freeReady(e) {
  return !e.placeholder && e.routable && !e.cooling && e.tier === "free" && e.health?.state !== "UNAVAILABLE";
}
function modelRow(e) {
  const row = el("div", "item model-row");
  row.setAttribute("aria-selected",String(STATE.sel === e.key));
  row.title = e.key;
  const main = el("div", "item-main");
  const title = el("div", "item-title");
  title.append(el("b",null,e.id), healthChip(e.cooling ? "COOLDOWN" : e.health?.state));
  if (!e.routable) title.append(el("span","pill","不可用"));
  const sub = el("div","item-sub");
  sub.append(el("span","provider",e.provider),el("span","num",e.requests.toLocaleString() + " 次请求"),el("span","num",fmtNum(e.tokens) + " tokens"));
  if (e.ttfbP50 != null) sub.append(el("span","num",e.ttfbP50+" ms"));
  if (e.multiplier != null) sub.append(el("span","num","倍率 ×"+e.multiplier));
  main.append(title, sub);
  const right = el("div", "item-right");
  const tier = e.tier === "free" ? "免费" : STATE.cat.budget.freeLock ? "已锁定" : "成本 " + e.costIndex;
  const tag = el("span", "pill", tier);
  tag.dataset.tier = e.tier;
  right.append(tag, el("span","num","评分 " + e.score));
  row.append(main, right);
  return row;
}
function quotaOf(id) { return STATE.quotas?.rows?.find((r) => r.id === id) ?? null; }
function coolCountdown(iso) {
  if (!iso) return null;
  const ms = Date.parse(iso) - Date.now();
  if (!(ms > 0)) return null;
  const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000);
  return h > 0 ? h + "h" + (m ? m + "m" : "") : m + "m";
}
function decisionRow(d) {
  const row = el("div", "item");
  row.setAttribute("aria-selected", String(STATE.sel === d.id));
  const main = el("div", "item-main");
  const title = el("div", "item-title");
  title.append(el("b", null, d.model || d.virtual || "—"));
  const okPill = el("span", "pill", wasCancelled(d) ? "已取消" : d.upstream?.ok ? "成功" : d.upstream ? "失败" : "已记录");
  if (d.upstream && !wasCancelled(d)) okPill.dataset.health = d.upstream.ok ? "HEALTHY" : "UNAVAILABLE";
  title.append(okPill);
  if (d.failover) title.append(el("span", "pill", "切换"));
  const sub = el("div", "item-sub");
  sub.append(el("span", null, d.client || d.policy || ""), el("span", null, "→ " + (d.chosen || "无")), el("span", "num", (d.upstream?.ms ?? "—") + " ms"), el("span", null, ago(d.at)));
  if (d.upstream?.tokens) sub.append(el("span", "num", (d.upstream.estimated ? "约 " : "") + d.upstream.tokens + " token"));
  if (d.clientRoute) sub.append(el("span", "pill", "专用入口"));
  main.append(title, sub);
  const right = el("div", "item-right");
  right.append(el("b", "num", String(d.eligible ?? 0) + " 候选"), el("span", null, String(d.upstream?.status ?? "")));
  row.append(main, right);
  return row;
}

/* ---------- 概览 ---------- */
function renderOverview(box) {
  const cat = STATE.cat;
  const fails = STATE.decisions.filter((d) => d.upstream && !d.upstream.ok && !wasCancelled(d));
  const free = cat.entries.filter(freeReady);
  const usableModels = cat.entries.filter(e => cat.budget.paidAllow ? e.routable && !e.placeholder && !e.cooling && e.health?.state !== "UNAVAILABLE" : freeReady(e));
  const cards = el("div", "cards");
  const card = (label, value, sub, ok) => {
    const c = el("div", "card card-stat");
    c.dataset.ok = ok == null ? "" : String(ok);
    c.append(el("small", null, label), el("b", null, value), el("span", null, sub || ""));
    return c;
  };
  cards.append(
    card("独立网关", cat.source.online ? "运行中" : "不可达", "版本 " + (cat.source.version ?? "未知"), cat.source.online),
    card("可用模型", String(usableModels.length), "共 " + cat.entries.filter((e) => !e.placeholder).length + " 个在列模型"),
    card("API 渠道", new Set(cat.entries.filter(m=>!m.placeholder).map(m=>m.provider)).size, "缓存命中率 " + pct(cat.totals.cacheRate)),
    card("今日请求", String(cat.budget?.usedToday ?? 0), cat.budget?.requestsPerDay ? "上限 " + cat.budget.requestsPerDay : "未设上限"),
    card("今日 token", fmtNum(cat.budget?.tokensDay ?? 0), cat.budget?.tokensPerDay ? "上限 " + fmtNum(cat.budget.tokensPerDay) : "本月 " + fmtNum(cat.budget?.tokensMonth ?? 0)),
    card("近期异常", String(fails.length), fails.length ? "最近一次 " + ago(fails[0]?.at) : "无", fails.length ? 0 : 1),
    card("免费模型", String(free.length), "当前可用的零价模型"),
    card("当前策略", cat.profiles?.[cat.policy]?.label.split(" ").at(-1) || cat.policy, cat.budget.freeLock ? "付费调用已锁定" : "使用本机预算设置"),
  );
  cards.classList.add("kpis");
  box.append(el("h2", null, "运行概览"));
  box.append(cards);

  box.append(el("h3", null, "网关状态"));
  const ans = el("div", "rows");
  ans.append(
    kv("连接状态", cat.source.online ? "上游可达，网关在线" : "上游不可达"),
    kv("当前策略", (cat.profiles?.[cat.policy]?.label) || cat.policy),
    kv("免费模型", free.length ? free.length + " 个可用 · 在模型目录中筛选免费模型" : "暂无可用免费模型"),
    kv("今日用量", (cat.budget?.usedToday ?? 0) + " 次请求 · " + fmtNum(cat.budget?.tokensDay ?? 0) + " token" + (cat.budget?.tokensMonth ? "（本月 " + fmtNum(cat.budget.tokensMonth) + "）" : "")),
    kv("最近异常", fails.length ? fails[0].model + " " + fails[0].upstream.status + " · " + ago(fails[0].at) : "无"),
  );
  box.append(ans);

  const alerts = STATE.quotas?.alerts ?? [];
  box.append(el("h3", null, "提醒" + (alerts.length ? " · " + alerts.length : "")));
  if (!alerts.length) box.append(el("div", "note", "当前没有需要处理的额度或预算提醒"));
  else {
    const list = el("div", "rows");
    for (const a of alerts.slice(0, 8)) {
      const row = el("div", "row");
      row.dataset.severity = a.severity;
      row.append(el("span", null, a.title), el("small", null, a.detail || ""));
      list.append(row);
    }
    if (alerts.length > 8) list.append(el("div", "note", `其余 ${alerts.length - 8} 条提醒未显示`));
    box.append(list);
  }

  box.append(el("h3", null, "最近异常"));
  const failList = el("div", "mini-list");
  if (!fails.length) failList.append(el("div", "empty", "没有失败记录"));
  fails.slice(0, 4).forEach((d) => {
    const r = el("div", "mini-row");
    const tag = d.upstream?.partial ? " · 断流" : "";
    r.append(el("span", null, (d.chosen || d.model) + " · " + d.upstream.status + tag + " · " + ago(d.at)), el("span", "num", (d.upstream.ms ?? "—") + " ms"));
    failList.append(r);
  });
  box.append(failList);

  box.append(el("h3", null, "最近请求"));
  const rec = el("div", "mini-list");
  if (!STATE.recent.length) rec.append(el("div", "empty", "还没有请求"));
  STATE.recent.slice(0, 6).forEach((r) => {
    const row = el("div", "mini-row");
    row.append(el("span", null, r.key), el("span", "num", (r.status === 499 ? "已取消 " : r.ok ? "成功 " : "失败 ") + r.ms + " ms"));
    rec.append(row);
  });
  box.append(rec);
}

/* ---------- 客户端 ---------- */
async function renderClients(box) {
  const SB_ORIGIN = location.origin.replace(/\/$/, "");
  box.append(el("h2", null, "API 接入指南"));
  box.append(el("p", "lead", "在客户端的服务商设置中填写 Base URL、API Key 和模型名，保存后照常使用。使用专用地址可以给每个客户端单独切换模型。"));
  const entries = el("div","guide-list");
  for (const c of STATE.clients?.clients || []) {
    const item = el("div","guide-item");
    const info = el("div","guide-info");
    info.append(el("strong",null,c.name),el("code",null,addr(c)));
    const config = el("button","btn","API 接入");
    config.setAttribute("aria-label",c.name+" API 接入");
    config.onclick = () => guide(c);
    item.append(info,config);
    entries.append(item);
  }
  if (!entries.children.length) entries.append(el("p","failed","请刷新以载入专用入口。"));
  box.append(entries,el("h3", null, "通用 API 地址"),el("p","lead","其他客户端可以直接使用以下参数。通用地址按请求中的模型或策略选路。"));
  box.append(codeBlock("OpenAI 兼容", `base_url = ${SB_ORIGIN}/v1\napi_key  = sb-local\nmodel    = auto-free`, "支持 Chat Completions 和 Responses。本机占位密钥不会转发给上游。"));
  box.append(codeBlock("Anthropic 兼容", `ANTHROPIC_BASE_URL=${SB_ORIGIN}\nANTHROPIC_AUTH_TOKEN=sb-local\nANTHROPIC_MODEL=auto-free`, "使用根地址，客户端会自动追加 /v1/messages。"));
  box.append(await remoteCard());
  box.append(el("h3", null, "可用虚拟模型"));
  const rows = el("div", "rows");
  for (const [id, policy] of Object.entries(STATE.cat.profiles || {})) rows.append(kv(id ? "auto" + (id === "smart" ? "" : "-" + id) : id, policy.label));
  box.append(rows);
}

/* ---------- 设置 ---------- */
function renderSettings(box) {
  const cat = STATE.cat;
  box.append(el("h2", null, "设置"));
  const card = el("div", "card");
  card.append(el("b", null, "预算与限额"), el("small", "card-note", "所有限额先预留再按真实 usage 结算，并发请求不会一起越过上限。0 = 不限。超限返回 429 并写进决策记录。"));
  const num = (label, key, unit) => {
    const inp = el("input", "input");
    inp.type = "number"; inp.min = "0"; inp.dataset.budgetKey = key;
    inp.value = String(cat.budget?.[key] ?? 0);
    const wrap = el("label", "form-row");
    wrap.append(el("small", "card-note", label + (unit ? "（" + unit + "）" : "")), inp);
    return wrap;
  };
  const bRow = el("div", "rows");
  bRow.append(num("每日请求上限", "requestsPerDay", "次"),
    num("每日 token 上限", "tokensPerDay", "token"),
    num("每月 token 上限", "tokensPerMonth", "token"));
  card.append(bRow);
  const paid = el("label", "form-row");
  const paidBox = el("input"); paidBox.type = "checkbox"; paidBox.dataset.budgetKey = "paidAllow";
  paidBox.checked = cat.budget?.paidAllow !== false;
  paidBox.disabled = !!cat.budget?.freeLock;
  paid.append(paidBox, el("small", "card-note", cat.budget?.freeLock ? "仅使用已核实零费率的免费模型。付费调用已锁定。" : "允许使用付费资源"));
  card.append(paid);
  const scopes = el("div", "rows");
  scopes.append(el("small", "card-note", "按客户端 / 按模型 token 限额，一行一条：名字=token。留空 = 全部不限。"));
  const cliBox = el("textarea", "input"); cliBox.rows = 3; cliBox.placeholder = "Claude Code=200000";
  cliBox.value = Object.entries(cat.budget?.tokensByClient ?? {}).map(([k, v]) => k + "=" + v).join("\n");
  const modBox = el("textarea", "input"); modBox.rows = 3; modBox.placeholder = "traecode/deepseek-v4.1-flash=500000";
  modBox.value = Object.entries(cat.budget?.tokensByModel ?? {}).map(([k, v]) => k + "=" + v).join("\n");
  const parseMap = (text) => {
    const out = {};
    for (const raw of String(text || "").split(/\n+/)) {
      const line = raw.trim(); if (!line) continue;
      const at = line.lastIndexOf("="); if (at <= 0) continue;
      const k = line.slice(0, at).trim(); const v = Number(line.slice(at + 1).trim());
      if (k && Number.isFinite(v) && v >= 0) out[k] = v;
    }
    return out;
  };
  scopes.append(el("small", "card-note", "客户端"), cliBox, el("small", "card-note", "模型"), modBox);
  card.append(scopes);
  const save = el("button", "btn btn-primary", "保存预算");
  save.onclick = async () => {
    const body = { tokensByClient: parseMap(cliBox.value), tokensByModel: parseMap(modBox.value), paidAllow: paidBox.disabled ? undefined : paidBox.checked };
    for (const inp of card.querySelectorAll("[data-budget-key]")) {
      if (inp.type === "checkbox") continue;
      const v = Number(inp.value);
      if (Number.isFinite(v) && v >= 0) body[inp.dataset.budgetKey] = v;
    }
    save.disabled = true;
    const r = await fetch("/api/budget", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    save.disabled = false;
    save.textContent = r.ok ? "已保存" : "保存失败";
    if (r.ok) load(true);
    setTimeout(() => (save.textContent = "保存预算"), 1500);
  };
  card.append(save);
  card.append(el("div", "rows",
    kv("今日请求（含上游增量）", String(cat.budget?.usedToday ?? 0)),
    kv("今日 token", fmtNum(cat.budget?.tokensDay ?? 0) + (cat.budget?.pending ? " · 在途 " + fmtNum(cat.budget.pending) : "")),
    kv("本月 token", fmtNum(cat.budget?.tokensMonth ?? 0))));
  const reset = el("button", "btn", "重置今日计数");
  reset.onclick = async () => {
    if (!confirm("重置今日请求计数为 0？只清理本机计数，不影响上游和调用历史。")) return;
    reset.disabled = true;
    const r = await fetch("/api/budget", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ resetToday: true }) });
    const d = await r.json();
    reset.disabled = false;
    if (r.ok) { await load(true); }
    else alert(d.error || "重置失败");
  };
  card.append(reset, el("small", "card-note", "压测或数据异常污染计数时，用这里显式归零；操作记录在上一次响应 previous 中可追溯。"));
  box.append(card);

  const to = el("div", "card");
  to.append(el("b", null, "超时阈值"));
  const f1 = el("input", "input");
  f1.type = "number"; f1.min = "0"; f1.value = String(cat.timeouts?.firstByteMs ?? 8000);
  const f2 = el("input", "input");
  f2.type = "number"; f2.min = "0"; f2.value = String(cat.timeouts?.totalMs ?? 120000);
  const saveTo = el("button", "btn btn-primary", "保存");
  saveTo.onclick = async () => {
    const firstByteMs = Number(f1.value) || 0;
    const totalMs = Number(f2.value) || 0;
    await fetch("/api/timeouts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ firstByteMs, totalMs }) });
    saveTo.textContent = "已保存"; load(true); setTimeout(() => (saveTo.textContent = "保存"), 1200);
  };
  const rowTo = el("div", "form-row");
  rowTo.append(
    el("small", "card-note", "首字节 ms"), f1,
    el("small", "card-note", "总时长 ms"), f2,
    saveTo,
    el("small", "card-note", "超时返回 504 并记录原因；有备用候选时自动换模。")
  );
  to.append(rowTo);
  box.append(to);

  const theme = el("div", "card");
  theme.append(el("b", null, "外观"));
  const trow = el("div", "form-row");
  const applyTheme = setTheme;
  const currentTheme = () => document.documentElement.getAttribute("data-theme") || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  const light = el("button", "btn", "浅色");
  const dark = el("button", "btn", "深色");
  light.dataset.appearance = "light"; dark.dataset.appearance = "dark";
  const syncTheme = () => { light.dataset.active = String(currentTheme() === "light"); dark.dataset.active = String(currentTheme() === "dark"); };
  light.onclick = () => { applyTheme("light"); syncTheme(); }; dark.onclick = () => { applyTheme("dark"); syncTheme(); };
  syncTheme();
  trow.append(light, dark);
  theme.append(trow);
  box.append(theme);

  const cfg = el("div", "card");
  cfg.append(el("b", null, "配置备份"), el("small", "card-note", "导出策略、预算、超时和权重（不含密钥与账号）；导入会按字段覆盖并写回 settings.json。"));
  const cfgRow = el("div", "form-row");
  const exp = el("button", "btn", "导出配置");
  exp.onclick = async () => {
    const r = await fetch("/api/config/export", { headers: { "x-sb-admin": await adminToken() } });
    const body = await r.text();
    const a = el("a");
    a.href = URL.createObjectURL(new Blob([body], { type: "application/json" }));
    a.download = "switchboard-config-" + new Date().toISOString().slice(0, 10) + ".json";
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const file = el("input", "input"); file.type = "file"; file.accept = ".json";
  const imp = el("button", "btn btn-primary", "导入配置");
  imp.onclick = async () => {
    const f = file.files?.[0];
    if (!f) { imp.textContent = "先选文件"; setTimeout(() => (imp.textContent = "导入配置"), 1500); return; }
    const text = await f.text();
    let abs = ""; try { abs = f.name; } catch {}
    const r = await fetch("/api/config/import", { method: "POST", headers: { "content-type": "application/json", "x-sb-admin": await adminToken() }, body: text });
    const j = await r.json().catch(() => ({}));
    imp.textContent = r.ok ? "已导入 " + (j.applied ?? []).join("/") : "失败";
    load(true);
    setTimeout(() => (imp.textContent = "导入配置"), 2500);
  };
  cfgRow.append(exp, file, imp);
  cfg.append(cfgRow);
  box.append(cfg);
  const data = el("div", "card");
  data.append(el("b", null, "数据"));
  const drows = el("div", "rows");
  drows.append(kv("决策记录", "Source/data/decisions.json · " + STATE.decisions.length + " 条"),
    kv("实测延迟", "Source/data/latency.json"), kv("网关设置", "Source/data/settings.json"),
    kv("上游", cat.source.mode==="standalone"?"服务商直连":"本地测试"));
  data.append(drows);
  const clr = el("button", "btn", "清空决策记录");
  clr.onclick = async () => {
    if (!confirm("清空本地决策记录？（不可恢复）")) return;
    await fetch("/api/decisions/clear", { method: "POST" });
    load(true);
  };
  data.append(clr);
  box.append(data);
}

/* ---------- 详情 ---------- */
async function adminToken() {
  if (STATE.adminToken) return STATE.adminToken;
  try { STATE.adminToken = (await (await fetch("/api/admin-token")).json()).token; } catch {}
  return STATE.adminToken ?? "";
}
function renderRouting(box, cat) {
  box.append(el("h2", null, "策略与调度"));
  box.append(el("p", "lead", "全局策略用于 auto 请求和选择「跟随全局策略」的客户端。指定模型和其他独立策略保持不变。"));

  const prows = el("div", "cards");
  for (const [id, p] of Object.entries(cat.profiles)) {
    const c = el("div", "card");
    const head = el("div", "card-head");
    head.append(el("b", null, p.label));
    if (id === cat.policy) head.append(el("span", "pill", "当前"));
    c.append(head, el("span", "card-note", `q=${p.q} v=${p.v} r=${p.r} s=${p.s}${p.freeOnly ? " · 仅免费" : ""}`));

    // 高级：权重微调（默认折叠）
    const adv = el("details", "adv");
    adv.append(el("summary", null, "权重（高级）"));
    const grid = el("div", "wgrid");
    const inputs = {};
    for (const [k, label] of [["q", "质量"], ["v", "性价比"], ["r", "可靠"], ["s", "速度"]]) {
      const lab = el("label", "wrow");
      lab.append(el("span", null, label));
      const inp = el("input", "winput");
      inp.type = "number"; inp.min = "0"; inp.max = "100"; inp.step = "0.1"; inp.value = String(p[k] ?? 0);
      inputs[k] = inp; lab.append(inp); grid.append(lab);
    }
    const save = el("button", "btn btn-mini", "保存权重");
    save.onclick = async () => {
      const weights = Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, Number(i.value)]));
      const r = await fetch("/api/weights", { method: "POST", headers: { "content-type": "application/json", "x-sb-admin": await adminToken() }, body: JSON.stringify({ policy: id, weights }) });
      save.textContent = r.ok ? "已保存" : "失败";
      setTimeout(() => (save.textContent = "保存权重"), 1500);
      load(true);
    };
    const reset = el("button", "btn btn-mini", "恢复默认");
    reset.onclick = async () => {
      const r = await fetch("/api/weights", { method: "POST", headers: { "content-type": "application/json", "x-sb-admin": await adminToken() }, body: JSON.stringify({ policy: id, weights: { q: null, v: null, r: null, s: null } }) });
      reset.textContent = r.ok ? "已恢复" : "失败";
      setTimeout(() => (reset.textContent = "恢复默认"), 1500);
      load(true);
    };
    adv.append(grid, el("div", "wrow btns", save, reset));
    c.append(adv);
    const pick = el("button", "btn btn-mini", id === cat.policy ? "已启用" : "启用");
    pick.disabled = id === cat.policy;
    pick.onclick = async () => {
      pick.disabled = true;
      await fetch("/api/policy", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ policy: id }) });
      load(true);
    };
    c.append(pick);
    prows.append(c);
  }
  box.append(prows);

  box.append(el("h3", null, "虚拟入口 → 策略"));
  const vt = el("div", "code");
  vt.textContent = Object.entries(cat.profiles)
    .map(([id]) => `${"auto" + (id === "smart" ? "" : "-" + id)}  →  ${id}`)
    .join("\n");
  box.append(vt);

  box.append(el("h3", null, "硬性过滤（不通过直接排除，评分不掩盖）"));
  const rules = el("div", "rows");
  [
    ["不可用", "routable=false / 渠道不可用"],
    ["近期连续失败", "health=UNAVAILABLE"],
    ["免费策略", "tier≠free 一律排除（不静默降级付费）"],
    ["工具调用", "capabilities.tools=false"],
    ["图像输入", "capabilities.vision=false"],
    ["结构化输出", "capabilities.json=false"],
    ["上下文不足", "contextLength < 请求要求"],
  ].forEach(([k, v]) => rules.append(kv(k, v)));
  box.append(rules);

  box.append(el("h3", null, "当前候选前 6（含排除原因）"));
  const top = el("div", "mini-list");
  const chosen = STATE.lastRoute;
  (chosen?.candidates ?? []).slice(0, 6).forEach((c) => {
    const row = el("div", "mini-row");
    row.append(el("span", null, c.key));
    row.append(el("span", "num", c.excluded ? "排除：" + c.excluded : "候选 " + c.score));
    top.append(row);
  });
  if (!chosen) top.append(el("div", "empty", "发一次请求后这里会显示真实候选与排除原因"));
  box.append(top);
}

function renderAnalytics(box, cat) {
  const requests = STATE.decisions.filter(d => d.kind === "request");
  const ds = requests.filter(d => !wasCancelled(d));
  const canceled = requests.length - ds.length;
  const ok = ds.filter((d) => d.upstream?.ok).length;
  const fail = ds.length - ok;
  const lat = ds.map((d) => d.upstream?.ms).filter((x) => typeof x === "number");
  const p = (pct) => {
    if (!lat.length) return "—";
    const s = [...lat].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor(pct * s.length))] + " ms";
  };
  const dec = ds.map((d) => d.decideMs).filter((x) => typeof x === "number").sort((a, b) => a - b);
  const dp = (pct) => (dec.length ? dec[Math.min(dec.length - 1, Math.floor(pct * dec.length))] + " ms" : "—");
  // 网关自身附加延迟：只算 totalMs - upstreamMs，供应商排队/生成不计入（口径写在 /api/latency 的 note 里）
  const gw = ds.map((d) => d.latency?.gwMs).filter((x) => typeof x === "number").sort((a, b) => a - b);
  const gp = (pct) => (gw.length ? gw[Math.min(gw.length - 1, Math.floor(pct * gw.length))].toFixed(1) + " ms" : "—");

  box.append(el("h2", null, "用量分析"));
  box.append(el("p", "lead", `今日和本月用量取自本地账本。成功率与延迟按最近 ${requests.length} 条请求计算，已排除 ${canceled} 条客户端取消的请求。`));

  const cards = el("div", "cards");
  const mk = (label, value, note) => {
    const c = el("div", "card");
    c.append(el("small", null, label), el("b", null, value), el("span", null, note));
    return c;
  };
  const usage = STATE.usage;
  const number = v => (v || 0).toLocaleString("zh-CN");
  const stat = usage || cat.budget;
  cards.classList.add("kpis");
  cards.append(
    mk("今日请求", number(stat.reqDay ?? cat.budget.usedToday), "按本机日期统计"),
    mk("今日用量 · Tokens", number(stat.tokensDay), "输入 " + number(stat.inputDay) + " · 输出 " + number(stat.outputDay)),
    mk("本月用量 · Tokens", number(stat.tokensMonth), "今日含估算 " + number(stat.estimatedDay)),
    mk("近期成功率", ds.length ? pct(ok / ds.length) : "—", "成功 " + ok + " · 失败 " + fail + " · 取消 " + canceled)
  );
  box.append(cards);

  if (usage) {
    if (usage.persistenceError) box.append(el("p", "note", "账本写入失败 · " + usage.persistenceError));
    const split = el("div","usage-split");
    for (const [label, values] of [["今日各客户端用量", usage.byClient], ["今日各模型用量", usage.byModel]]) {
      const rows = Object.entries(values ?? {}).sort((a, b) => b[1] - a[1]);
      const group = el("section","usage-group", el("h3",null,label));
      for (const [name, count] of rows) {
        const share = count / (usage.tokensDay || 1);
        const bar = el("div","bar",el("i"));
        bar.firstChild.style.width = Math.min(100,share * 100) + "%";
        group.append(el("div","usage-label",el("span",null,name),el("b","num",count.toLocaleString() + " · " + pct(share))),bar);
      }
      if (!rows.length) group.append(el("div","note","今天还没有完成的请求"));
      split.append(group);
    }
    box.append(split);
  }
  const latency = el("div","mini-list");
  for (const [label,value] of [
    ["上游耗时",p(.5) + " / " + p(.95)],
    ["网关附加耗时",gp(.5) + " / " + gp(.95)],
    ["路由决策耗时",dp(.5) + " / " + dp(.95)]
  ]) latency.append(el("div","mini-row",el("span",null,label),el("span","num",value)));
  box.append(el("h3", null, "请求延迟 · P50 / P95"), latency,
    el("h3", null, "上游统计"),el("div","rows", kv("累计用量",fmtNum(cat.totals.tokens) + " tokens"),kv("缓存命中率",pct(cat.totals.cacheRate))));
  box.append(el("h3", null, "各模型成功率与耗时（至少 3 次请求）"));
  const by = new Map();
  for (const d of ds) {
    const k = d.chosen || d.model || "?";
    const o = by.get(k) ?? { n: 0, ok: 0, ms: [] };
    o.n++;
    if (d.upstream?.ok) o.ok++;
    if (typeof d.upstream?.ms === "number") o.ms.push(d.upstream.ms);
    by.set(k, o);
  }
  const mini = el("div", "mini-list");
  [...by.entries()].sort((a, b) => b[1].n - a[1].n).forEach(([k, o]) => {
    const rate = o.n >= 3 ? ((o.ok / o.n) * 100).toFixed(0) + "%" : "样本不足";
    const avg = o.ms.length ? Math.round(o.ms.reduce((s, x) => s + x, 0) / o.ms.length) + "ms" : "—";
    const row = el("div", "mini-row");
    row.append(el("span", null, k));
    row.append(el("span", "num", `${o.n} 次 · ${rate} · 平均 ${avg}`));
    mini.append(row);
  });
  if (!by.size) mini.append(el("div", "empty", "还没有请求样本"));
  box.append(mini);

  box.append(el("h3", null, "异常分布"));
  const errs = new Map();
  for (const d of ds) if (!d.upstream?.ok) {
    const key = (d.error || "未知") + " · " + (d.upstream?.status ?? "?");
    errs.set(key, (errs.get(key) ?? 0) + 1);
  }
  const em = el("div", "mini-list");
  [...errs.entries()].sort((a, b) => b[1] - a[1]).forEach(([k, n]) => {
    const row = el("div", "mini-row");
    row.append(el("span", null, k), el("span", "num", n + " 次"));
    em.append(row);
  });
  if (!errs.size) em.append(el("div", "empty", "没有异常记录"));
  box.append(em);
}

function renderInspector() {
  const box = $("#inspector");
  box.innerHTML = "";
  const cat = STATE.cat;
  if (!cat) return;
  const hideFor = ["overview", "clients", "settings"];
  box.style.display = hideFor.includes(STATE.view) ? "none" : "";

  if (STATE.view === "activity" && STATE.sel) {
    const d = STATE.decisions.find((x) => x.id === STATE.sel);
    if (d) return renderDecision(d, box);
  }
  const entry = cat.entries.find((e) => e.key === STATE.sel);
  if (entry) return renderEntry(entry, box, cat);
  box.append(el("div", "empty", "选一条看详情"));
}

function renderEntry(entry, box, cat) {
  box.append(el("h2", null, entry.key));
  const head = el("div", "item-sub");
  head.append(tierChip(entry.tier), healthChip(entry.health?.state), el("span", null, STATE.cat.budget.freeLock && entry.tier !== "free" ? "未通过免费核验" : entry.routable ? "可路由" : "不可路由"), el("span", null, "Q" + Math.round(entry.quality)), el("span", null, entry.benchScore != null ? "评测 " + Math.round(entry.benchScore * 10) + "/10" : "评测 —"));
  box.append(head);
  const copyID = el("button","btn btn-mini","复制模型 ID");
  copyID.onclick = () => copy(entry.key,copyID);
  const tools = el("div","ww-actions",copyID,el("small","",entry.multiplier == null ? "未提供费率" : "平台倍率 ×"+entry.multiplier));
  box.append(tools);
  if (entry.health?.n) box.append(el("div", "note", `近 ${entry.health.n} 次：成功 ${entry.health.ok}，连续失败 ${entry.health.streak}，最后 ${ago(entry.health.lastAt)}`));

  const probeRow = el("div", "probe-row");
  const probeBtn = el("button", "probe-btn", "试跑一次");
  const probeOut = el("span", "probe-out", entry.ttfbMeasured ? "首字节已实测 " + entry.ttfbP50 + " ms" : "速度还没实测");
  const locked = STATE.cat.budget.freeLock && entry.tier !== "free";
  if (locked) { probeBtn.disabled = true; probeOut.textContent = "仅允许已核实零费率的模型"; }
  probeBtn.onclick = async () => {
    probeBtn.disabled = true; probeOut.textContent = "请求中…";
    try {
      const d = await fetch("/api/probe", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: entry.key }) }).then((r) => r.json());
      probeOut.textContent = d.ok ? "首字节 " + d.ttfbMs + " ms · 总计 " + d.totalMs + " ms" + (d.credit != null ? " · 积分 " + d.credit : "") : "失败 " + (d.status || "") + " " + (d.error?.message || d.error || "");
    } catch (e) { probeOut.textContent = "失败 " + e.message; }
    probeBtn.disabled = false;
    load(true);
  };
  if (freeReady(entry) && STATE.clients?.available && !STATE.clients.broken) {
    const assign = el("button","btn btn-primary","指定客户端");
    assign.onclick = () => assignModel(entry.key,managerContext());
    probeRow.append(assign);
  }
  probeRow.append(probeBtn, probeOut);
  box.append(probeRow);

  box.append(el("h3", null, "评分"));
  const meters = el("div", "rows");
  meters.append(meter("能力", entry.quality), meter("性价比", entry.value), meter("历史成功率", entry.reliability * 100), meter("速度", entry.speed * 100), meter("成本", entry.costIndex));
  box.append(meters);

  box.append(el("h3", null, "模型能力"));
  const caps = el("div", "rows");
  const capName = { tools: "工具调用", vision: "图像输入", reasoning: "推理", coding: "代码" };
  for (const [k, v] of Object.entries(entry.capabilities ?? {})) {
    if (k === "contextLength") { if (v) caps.append(kv("上下文", v.toLocaleString() + " tokens")); continue; }
    caps.append(kv(capName[k] || k, v == null ? "未知" : v ? "是" : "否"));
  }
  box.append(caps);

  box.append(el("h3", null, "用量"));
  const u = el("div", "rows");
  u.append(kv("请求", String(entry.requests)), kv("token", fmtNum(entry.tokens)), kv("缓存命中", pct(entry.cacheEfficiency)),
    kv("TTFB P50", entry.ttfbP50 == null ? "UNKNOWN" : entry.ttfbP50 + " ms" + (entry.ttfbMeasured ? "（实测）" : "（历史）")), kv("综合分", String(entry.score)));
  box.append(u);

  if (!entry.routable) box.append(el("h3", null, "为什么不可路由"), el("div", "note", entry.why || "—"));
}

function renderDecision(d, box) {
  box.append(el("h2", null, d.model || d.virtual));
  const head = el("div", "item-sub");
  head.append(el("span", "pill", d.policy || "manual"), el("span", null, "→ " + (d.chosen || "无")), el("span", "num", ago(d.at)),
    el("span", "num", (d.upstream?.ms ?? "—") + " ms"), el("span", null, "状态 " + (d.upstream?.status ?? "—")));
  box.append(head);
  box.append(el("h3", null, "决策理由"), el("div", "note", d.reason || "—"));
  if (d.failover) box.append(el("div", "note", `安全切换：${d.failover.from} → ${d.failover.to}（${d.failover.reason}）`));
  const rq = d.requirements || {};
  box.append(el("h3", null, "请求要求"));
  const rr = el("div", "rows");
  rr.append(kv("工具调用", rq.tools ? "需要" : "不需要"), kv("图像输入", rq.vision ? "需要" : "不需要"), kv("结构化输出", rq.json ? "需要" : "不需要"), kv("客户端", d.client || "未知"));
  box.append(rr);
  box.append(el("h3", null, `候选（${(d.candidates || []).length}）`));
  const table = el("div", "cand");
  for (const c of d.candidates || []) {
    const row = el("div", "cand-row");
    row.dataset.excluded = c.excluded ? "1" : "0";
    const bs = STATE.cat?.entries?.find((x) => x.key === c.key)?.benchScore;
    row.append(el("span", "cand-key", c.key), el("span", "num", String(c.score)), el("span", "cand-why", (c.excluded || "参与排序") + (bs != null ? " · 评测 " + Math.round(bs * 10) + "/10" : "")));
    table.append(row);
  }
  box.append(table);
  if (d.upstream) {
    box.append(el("h3", null, "执行"));
    const u = el("div", "rows");
    /* 取消 / 断流要在界面上说得清：499 不是「服务器坏了」，是「你点了停止」；
       partial=true 表示客户端已经看到内容，这条流是半截的，不能当完整回答。 */
    const cancel = wasCancelled(d);
    u.append(kv("结果", cancel ? "已取消（客户端断开）" : d.upstream.ok ? "成功" : "失败"));
    u.append(kv("状态码", String(d.upstream.status ?? "—") + (cancel ? "（499 = 客户端主动断开）" : "")));
    u.append(kv("耗时", (d.upstream.ms ?? "—") + " ms"), kv("token", String(d.upstream.tokens ?? "—")));
    if (typeof d.upstream.bytes === "number" && d.upstream.bytes > 0) u.append(kv("已写出字节", String(d.upstream.bytes)));
    if (d.upstream.partial) u.append(kv("输出", "部分输出（已告知客户端断流）"));
    if (d.upstream.reason) u.append(kv("原因", String(d.upstream.reason)));
    box.append(u);
  }
  if (d.error) box.append(el("h3", null, "错误"), el("div", "note", d.error));
  box.append(el("div", "note", "请求正文不落盘；此处只保留决策与执行元数据。"));
}

/* ---------- 轻提示 ---------- */
function toast(msg) {
  const root = $("#toast-root") || (() => { const r = el("div", "toast-root"); r.id = "toast-root"; document.body.append(r); return r; })();
  const t = el("div", "toast", msg);
  root.append(t);
  setTimeout(() => t.remove(), 2600);
}

const app = $(".app");
const navs = [...document.querySelectorAll(".nav")];
const mobile = matchMedia("(max-width: 800px)");
const slideDetails = matchMedia("(max-width: 1080px)");
const collection = ["models","accounts","activity"];
const label = id => navs.find(n => n.dataset.view === id)?.title || "客户端管理";
function addModels() { openModels(managerContext()); }
function managerContext() {
  return { state: STATE, ready: freeReady, ago, navigate, reload: load, toast, adminToken, addModels,
    refreshProviders() {
      if (STATE.view === "providers" && !preserveDraft()) render();
    },
    showModel(key,query=key) {
      navigate("models");
      STATE.q = $("#search").value = query;
      STATE.sel = key;
      render();
    }
  };
}
function setTheme(name) {
  document.documentElement.dataset.theme = name;
  try { localStorage.setItem("switchboard.theme", name); } catch {}
  document.querySelectorAll("[data-appearance]").forEach(b => b.dataset.active = String(b.dataset.appearance === name));
  if (new URL(location.href).searchParams.has("theme")) {
    const url = new URL(location.href);
    url.searchParams.set("theme",name);
    history.replaceState(null,"",url);
  }
}
function closePanels() {
  app.classList.remove("drawer-open", "detail-open");
  $("#policy").open = false;
}
function selectEntry(key, row) {
  STATE.sel = key;
  $("#list").querySelectorAll(".item").forEach(n => n.setAttribute("aria-selected", String(n === row)));
  renderInspector();
  $("#details").scrollTop = 0;
  if (slideDetails.matches) {
    app.classList.add("detail-open");
    $("#detail-close").focus();
  }
}
function navigate(view, push = true) {
  if(view==="wildwork")view="providers"; // 兼容原有书签
  closePanels();
  const current = navs.find(n => n.dataset.view === view) || navs[0];
  STATE.view = current.dataset.view;
  $("#inspector").replaceChildren();
  for (const nav of navs) {
    if (nav === current) nav.setAttribute("aria-current","page");
    else nav.removeAttribute("aria-current");
  }
  if (push) {
    const url = new URL(location.href);
    url.hash = "";
    if (STATE.view === "manager") url.searchParams.delete("view");
    else url.searchParams.set("view",STATE.view);
    if (location.href !== url.href) history.pushState(null,"",url);
  }
  STATE.q = $("#search").value = "";
  STATE.tier = "all";
  STATE.sel = null;
  $("#list").scrollTop = $("#details").scrollTop = 0;
  app.dataset.page = STATE.view;
  $("#page-name").textContent = label(STATE.view);
  document.title = label(STATE.view) + " · Switchboard";
  $("#probe-all").hidden = $("#add-models").hidden = STATE.view !== "models";
  $("#open-checkins").hidden = STATE.view !== "accounts";
  render();
}
function renderRail(cat) {
  $("#n-models").textContent = cat.entries.filter(e => !e.placeholder).length;
  $("#n-decisions").textContent = STATE.decisions.length;
  const today = STATE.usage?.tokensDay ?? cat.budget.tokensDay ?? 0;
  $("#side-tokens").textContent = today.toLocaleString("zh-CN");
  $("#side-requests").textContent = (STATE.usage?.reqDay ?? cat.budget.usedToday ?? 0) + " 次请求";
  const chart = $("#side-chart");
  const samples = STATE.decisions.filter(d => d.kind === "request").slice(0,18).reverse();
  chart.replaceChildren();
  const peak = Math.max(1,...samples.map(d => d.upstream?.ms || 0));
  chart.title = "最近 " + samples.length + " 次请求的上游耗时";
  for (const d of samples) {
    const bar = el("i");
    bar.style.height = Math.max(3, Math.round((d.upstream?.ms || 0) / peak * 24)) + "px";
    bar.title = (d.upstream?.ms ?? "—") + " ms";
    chart.append(bar);
  }
  const pf = $("#profiles");
  const names = { smart: "综合", free: "免费", fast: "低延迟", quality: "高能力", quota: "额度优先", coding: "代码", reasoning: "推理" };
  $("#policy-name").textContent = (names[cat.policy] || cat.policy) + "策略";
  if (!$("#policy").open || !pf.children.length) {
    pf.replaceChildren(el("small", null, "全局调度策略"));
    for (const [id, profile] of Object.entries(cat.profiles ?? {})) {
      const b = el("button", "", names[id] || profile.label);
      b.title = profile.label;
      b.setAttribute("aria-pressed",String(cat.policy === id));
      b.onclick = async () => {
        $("#policy").open = false;
        if (id === cat.policy) return;
        try {
          const result = await fetch("/api/policy", { method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify({policy:id}) });
          if (!result.ok) throw Error();
          await load(true);
          toast("已切换到" + b.textContent + "策略");
        } catch { toast("策略切换失败"); }
      };
      pf.append(b);
    }
  }
}
function render() {
  const cat = STATE.cat;
  if (!cat) return;
  renderRail(cat);
  const list = $("#list");
  const view = STATE.view;
  const page = !collection.includes(view);
  app.classList.toggle("no-inspector", page);
  $(".list-head").hidden = page;
  list.replaceChildren();
  list.className = page ? "list list-page" : "list collection";
  if (view === "manager") return renderManager(list,managerContext());
  if (view === "providers") return renderProviders(list,managerContext());
  if (view === "overview") return renderOverview(list);
  if (view === "clients") {
    const content = el("div");
    list.append(content);
    renderClients(content).catch(e => content.append(el("p", "note", e.message)));
    return;
  }
  if (view === "settings") return renderSettings(list);
  if (view === "routing") return renderRouting(list, cat);
  if (view === "analytics") return renderAnalytics(list, cat);

  const q = STATE.q.trim().toLowerCase();
  $("#search").placeholder = {models:"搜索模型或渠道", accounts:"搜索账号或渠道", activity:"搜索模型、客户端或决策"}[view];
  const filter = $("#tier-filter");
  filter.replaceChildren();
  filter.hidden = view !== "models";
  let rows, factory;
  if (view === "models") {
    const models = cat.entries.filter(e => !e.placeholder);
    for (const [id,name] of [["all","全部"],["free","免费"],["credit","其他"]]) {
      const chip = el("button","chip", name + " " + models.filter(e => id === "all" || e.tier === id).length);
      chip.setAttribute("aria-pressed", String(STATE.tier === id));
      chip.onclick = () => { STATE.tier = id; STATE.sel = null; list.scrollTop = 0; render(); };
      filter.append(chip);
    }
    rows = models.filter(e => (STATE.tier === "all" || e.tier === STATE.tier) && e.key.toLowerCase().includes(q));
    factory = modelRow;
  } else {
    rows = STATE.decisions.filter(d => !q || JSON.stringify(d).toLowerCase().includes(q));
    factory = decisionRow;
  }
  const key = row => view === "models" ? row.key : row.id;
  if (!rows.some(row => key(row) === STATE.sel)) {
    STATE.sel = rows.length ? key(rows[0]) : null;
    $("#details").scrollTop = 0;
  }
  if (!rows.length) list.append(el("div","empty",q ? "没有匹配结果，试试其他关键词" : "暂无记录"));
  for (const row of rows) {
    const item = factory(row);
    item.tabIndex = 0;
    item.setAttribute("role","button");
    item.onclick = () => selectEntry(key(row), item);
    item.onkeydown = ev => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); item.click(); } };
    list.append(item);
  }
  renderInspector();
}

/* ---------- 数据 ---------- */
let revision = 0;
async function load(force) {
  const ticket = ++revision;
  try {
    const [cat, rec, dec, route, quotas, usage, clients] = await Promise.all([
      fetch("/api/catalog" + (force ? "?refresh=1" : "")).then((r) => r.json()),
      fetch("/api/recent").then((r) => r.json()).catch(() => []),
      fetch("/api/decisions?limit=60").then((r) => r.json()).catch(() => []),
      fetch("/api/route", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "auto" }) }).then((r) => r.json()).catch(() => null),
      fetch("/api/quotas").then((r) => r.json()).catch(() => null),
      fetch("/api/usage").then(r => r.ok ? r.json() : null).catch(() => null),
      fetch("/api/client-routes").then(r => r.ok ? r.json() : null).catch(() => null),
    ]);
    if (ticket !== revision) return;
    if (!cat.source || !Array.isArray(cat.entries)) throw Error();
    STATE.clients = clients;
    STATE.usage = usage;
    STATE.cat = cat; STATE.recent = rec; STATE.decisions = dec; STATE.lastRoute = route; STATE.quotas = quotas;
    setStatus(cat.source.online, cat.source.online ? "直连在线" : "目录离线");
    if (!force && preserveDraft()) renderRail(cat);
    else render();
  } catch (error) {
    if (ticket !== revision) return;
    setStatus(false, "连接异常");
    if (!STATE.cat) $("#list").replaceChildren(el("div","empty","无法连接本机网关，请检查服务后点击刷新。"));
    console.warn("Switchboard", error.message);
  }
}
function preserveDraft() {
  return Boolean(document.querySelector(".list-page input:focus, .list-page textarea:focus, .list-page details[open], .quota-form:focus-within, dialog[open], .list-page [data-edited], .quota-form [data-edited]"));
}
document.addEventListener("input", e => {
  if (e.target.closest(".list-page,.quota-form")) e.target.dataset.edited = "true";
});
function setStatus(ok, text) {
  const s = $("#status"); s.dataset.ok = ok ? "1" : "0"; s.querySelector("span").textContent = text;
}

navs.forEach(n => n.onclick = () => navigate(n.dataset.view));
$("#add-models").onclick = addModels;
$("#open-checkins").onclick = () => navigate("providers");
$("#menu").onclick = () => {
  if (mobile.matches) {
    app.classList.toggle("drawer-open");
    $("#menu-close").focus();
  } else app.classList.toggle("collapsed");
};
$("#menu-close").onclick = $("#shade").onclick = closePanels;
$("#detail-close").onclick = () => {
  closePanels();
  $("#list").querySelector('[aria-selected="true"]')?.focus();
};
document.addEventListener("keydown", e => {
  if (e.key === "Escape") {
    if (app.classList.contains("detail-open")) $("#detail-close").click();
    else closePanels();
  }
});
document.addEventListener("click", e => {
  if (!e.target.closest("#policy")) $("#policy").open = false;
});
mobile.addEventListener("change",closePanels);
slideDetails.addEventListener("change",closePanels);
$("#appearance").onclick = () => setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
$("#usage-link").onclick = () => navigate("analytics");
$("#refresh").onclick = async function () {
  this.disabled = true;
  try { await load(true); }
  finally { this.disabled = false; }
};
$("#search").oninput = e => { STATE.q = e.target.value; $("#list").scrollTop = 0; render(); };
const endpoint = $("#endpoint");
$("#address").textContent = location.host + "/v1";
endpoint.title = "复制 " + location.origin + "/v1";
endpoint.onclick = async () => {
  try { await navigator.clipboard.writeText(location.origin + "/v1"); toast("已复制本机 API 地址"); }
  catch { toast(location.origin + "/v1"); }
};
const probeAllBtn = $("#probe-all");
if (probeAllBtn) {
  probeAllBtn.onclick = async () => {
    const old = [...probeAllBtn.childNodes];
    probeAllBtn.disabled = true; probeAllBtn.textContent = "试跑中…";
    try { const d = await fetch("/api/probe-all", { method: "POST" }).then((r) => r.json()); probeAllBtn.textContent = d.results.filter((x) => x.ok).length + "/" + d.probed + " 成功"; }
    catch { probeAllBtn.textContent = "失败"; }
    probeAllBtn.disabled = false; load(true);
    setTimeout(() => { probeAllBtn.replaceChildren(...old); }, 2500);
  };
}
function readLocation() {
  navigate(new URLSearchParams(location.search).get("view") || location.hash.slice(1) || "manager", false);
}
window.addEventListener("popstate", readLocation);
readLocation();
load();

setInterval(() => { if (!document.hidden) load(); }, 15000);
