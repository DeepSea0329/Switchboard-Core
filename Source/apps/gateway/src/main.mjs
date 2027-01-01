/**
 * Switchboard Gateway v0.3
 * 本机个人 AI 网关：虚拟模型 → 硬过滤 → 可解释打分 → 执行 → 记录决策。
 * 账号、渠道与模型路由由本机网关统一管理。
 */
import { createServer } from "node:http";

import { readFile, writeFile, mkdir, rename, realpath } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { join, extname, resolve } from "node:path";
import { directProviders, liveModels, capabilities } from "./direct.mjs";
import { hasAnswer, normalizeUsage, relay } from "./stream.mjs";
import * as RESP from "./responses.mjs";
import { fileURLToPath } from "node:url";
import { createHash, randomUUID } from "node:crypto";
import { createServer as createPipe } from "node:net";
import { createBudgetLedger, estimateTokens } from "./budget.mjs";
import { clientRoutes } from "./client-routes.mjs";
import { checkinInfo, localAction } from "./providers.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const GATEWAY = join(HERE, "..");
const SOURCE = join(GATEWAY, "..", "..");
const PUBLIC = join(GATEWAY, "public");
const DATA = process.env.SWITCHBOARD_DATA ? resolve(process.env.SWITCHBOARD_DATA) : join(SOURCE, "data");

// Windows 命名管道随进程释放。先认领数据目录，再读写账本或恢复任务。
await mkdir(DATA, { recursive: true });
const instance = createHash("sha256").update((await realpath(DATA)).toLowerCase()).digest("hex").slice(0, 20);
if (process.platform === "win32") {
  const guard = createPipe(socket => socket.destroy());
  await new Promise((resolve, reject) => {
    guard.once("error", e => {
      if (e.code !== "EADDRINUSE") return reject(e);
      console.error("[switchboard] 同一数据目录已有网关在运行");
      process.exit(3);
    });
    guard.listen("\\\\.\\pipe\\switchboard-" + instance, resolve);
  });
  guard.unref();
}
const managedClients = clientRoutes(DATA);
const legacyTasks = false;
const PORT = Number(process.env.SWITCHBOARD_PORT ?? 7861);
/* 端口是不是「用户明确要求」的：明确要求时撞端口要直说并退出，
   没明确要求时（默认 7861）允许自动顺延，避免托盘/一键启动因为别的程序占了 7861 就整机不可用。 */
const PORT_EXPLICIT = process.env.SWITCHBOARD_PORT != null && process.env.SWITCHBOARD_PORT !== "";
const HOST = "127.0.0.1";
const fixtureMode = Boolean(process.env.SWITCHBOARD_TEST_UPSTREAM);
const strictRates = !fixtureMode || Boolean(process.env.SWITCHBOARD_TEST_RATES);
const freeLock = true;
const paidEnabled = () => false;
const ROUTER_STATE = process.env.ROUTER_STATE ?? join(DATA, "model-scores.json");
const UPSTREAM_TIMEOUT = Number(process.env.SWITCHBOARD_TIMEOUT_MS ?? 120_000);

/* ---------------- 工具 ---------------- */
async function atomicJSON(file, value) {
  const tmp = file + "." + randomUUID() + ".tmp";
  await writeFile(tmp, JSON.stringify(value, null, file === settingsFile ? 2 : undefined));
  await rename(tmp, file);
}
const clamp = (v, lo = 0, hi = 100) => Math.min(hi, Math.max(lo, v));
const pickNum = (o, keys) => Object.fromEntries(Object.entries(o).filter(([k, v]) => keys.includes(k) && typeof v === "number" && Number.isFinite(v)));
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
function wilson(ok, fail, z = 1.96) {
  const n = ok + fail, pw = 5, prior = 0.5;
  const p = (ok + prior * pw) / (n + pw), ne = n + pw, z2 = z * z;
  return clamp(p + z2 / (2 * ne) - z * Math.sqrt((p * (1 - p) + z2 / (4 * ne)) / ne));
}
const speedScore = (ttfb) => (ttfb == null ? 0.5 : 1 / (1 + Math.exp((ttfb - 3000) / 1200)));
const creditCost = (credits, known) => (!known || credits == null ? 50 : credits <= 0 ? 100 : Math.round(clamp(100 - 22.5 * Math.log10(Math.max(1, credits))) * 100) / 100);
const ALIAS = { traecode: "traework" };

/* ---------------- 策略 ---------------- */
const PROFILES = {
  smart: { label: "SMART 综合", q: 3, v: 1.2, r: 1.5, s: 1 },
  free: { label: "FREE 只用免费", q: 2, v: 2, r: 1, s: 0.5, freeOnly: true },
  fast: { label: "FAST 低延迟", q: 1, v: 0.5, r: 1, s: 3 },
  quality: { label: "QUALITY 高能力", q: 3, v: 0.5, r: 1, s: 0.5 },
  quota: { label: "QUOTA 消化额度", q: 1.5, v: 2.5, r: 1, s: 0.5 },
  coding: { label: "CODING 写代码", q: 2.5, v: 1, r: 1, s: 1, prefer: "coding" },
  reasoning: { label: "REASONING 推理", q: 3, v: 1, r: 1, s: 0.5, prefer: "reasoning" },
};
/** 旧 profile 名兼容 */
const PROFILE_ALIAS = { "free-first": "free", cheapest: "quota", fastest: "fast" };
/** 虚拟模型 → 策略 */
const VIRTUAL = {
  auto: "smart", "auto-free": "free", "auto-fast": "fast", "auto-quality": "quality",
  "auto-quota": "quota", "auto-coding": "coding", "auto-reasoning": "reasoning", "auto-vision": "smart",
  "auto-orchestrator": "ORCHESTRATE", "auto-verified": "ORCHESTRATE", "auto-team": "ORCHESTRATE",
  "auto-robust": "quality", "auto-pro": "smart",
};
const VIRTUAL_LIST = Object.entries(VIRTUAL).filter(([, policy]) => legacyTasks || policy !== "ORCHESTRATE").map(([id, policy]) => ({ id, object: "model", owned_by: "switchboard", policy, virtual: true, orchestrate: policy === "ORCHESTRATE" }));
const MANUAL = "manual";

/* ---------------- 能力推断（未知即 null，不编造） ---------------- */
const NAME = {
  vision: /(?:vl|vision|gemini|glm-4v|gpt-4o|qwen2?-?vl)/i,
  reasoning: /(?:reason|thinking|r1\b|deepseek-v4|o3|o4)/i,
  coding: /(?:coder|code|edit|flash)/i,
};
function inferCapabilities(model) {
  return {
    vision: NAME.vision.test(model) ? true : null,
    reasoning: NAME.reasoning.test(model) ? true : null,
    coding: NAME.coding.test(model) ? true : null,
    tools: null,
    contextLength: null,
  };
}

/* ---------------- 设置 ---------------- */
/** 预算限制写入：只认已知键，数值必须是有限非负数；映射类（byClient/byModel）逐项校验。返回实际写入的键。 */
function applyBudgetLimits(body) {
  const applied = [];
  const numKeys = ["requestsPerDay", "tokensPerDay", "tokensPerMonth"];
  for (const k of numKeys) {
    if (body[k] === undefined) continue;
    const v = Number(body[k]);
    if (Number.isFinite(v) && v >= 0) { settings.budget[k] = v; applied.push(k); }
  }
  for (const k of ["tokensByClient", "tokensByModel"]) {
    if (body[k] === undefined) continue;
    if (body[k] === null) { delete settings.budget[k]; applied.push(k); continue; }
    if (typeof body[k] !== "object" || Array.isArray(body[k])) continue;
    const clean = {};
    for (const [name, v] of Object.entries(body[k])) {
      const n = Number(v);
      if (name && Number.isFinite(n) && n >= 0) clean[name] = n;
    }
    // 全部条目非法时不要写空对象：那会把已配置的限额悄悄清掉。清空请显式传 null。
    if (Object.keys(clean).length === 0 && Object.keys(body[k]).length > 0) continue;
    settings.budget[k] = clean; applied.push(k);
  }
  if (!freeLock && typeof body.paidAllow === "boolean") { settings.budget.paidAllow = body.paidAllow; applied.push("paidAllow"); }
  return applied;
}
const settingsFile = join(DATA, "settings.json");
let settings = { policy: "smart", budget: { requestsPerDay: 0, paidAllow: true }, timeouts: { firstByteMs: 8000, totalMs: 120000, nonStreamMs: 60000 } };
try {
  if (existsSync(settingsFile)) {
    const s = JSON.parse(await readFile(settingsFile, "utf8"));
    if (s.profile && !s.policy) settings.policy = PROFILE_ALIAS[s.profile] ?? s.profile;
    if (s.policy) settings.policy = PROFILE_ALIAS[s.policy] ?? s.policy;
    if (s.weights) settings.weights = s.weights;
    if (s.remote) settings.remote = s.remote;
    if (s.budget) settings.budget = { ...settings.budget, ...s.budget };
    if (s.timeouts) settings.timeouts = { ...settings.timeouts, ...s.timeouts };
  }
} catch {}
if (!PROFILES[settings.policy]) settings.policy = "smart";
async function saveSettings() { try { await mkdir(DATA, { recursive: true }); await atomicJSON(settingsFile, settings); } catch {} }

/* 预算账本（先预留 → 再按真实 usage 结算；并发请求在事件循环内串行占位，不会一起越过上限）。
   作用域见 src/budget.mjs：requests/day、tokens/day、tokens/month、tokens/client:*、tokens/model:*。 */
const budgetLedger = createBudgetLedger({ dataDir: DATA, getLimits: () => settings.budget ?? {} });
await budgetLedger.load();
function budgetLine() {
  const s = budgetLedger.snapshot();
  return { ...settings.budget, paidAllow: paidEnabled(), freeLock, usedToday: s.reqDay, inputDay: s.inputDay, outputDay: s.outputDay, estimatedDay: s.estimatedDay, tokensDay: s.tokensDay, tokensMonth: s.tokensMonth, pending: (s.pending?.tokens ?? 0), pendingReq: (s.pending?.reqs ?? 0) };
}

/* 人工额度登记：上游没有 resetAt/expiresAt/账户备注，由 Owner 手动录入。
   独立文件只读上游边界之外；绝不写回上游。 */
const quotaOverridesFile = join(DATA, "quota-overrides.json");
let quotaOverrides = {};
try { if (existsSync(quotaOverridesFile)) quotaOverrides = JSON.parse(await readFile(quotaOverridesFile, "utf8")) ?? {}; } catch {}
async function saveQuotaOverrides() {
  try { await mkdir(DATA, { recursive: true }); await writeFile(quotaOverridesFile, JSON.stringify(quotaOverrides, null, 2)); }
  catch (e) { console.error("saveQuotaOverrides failed", e?.message); throw e; }
}
function cleanQuotaPatch(b) {
  const out = {};
  for (const k of ["remaining", "resetAt", "expiresAt"]) {
    if (k in b) {
      const v = b[k];
      if (v === null || v === "") out[k] = null;
      else if (k === "remaining") {
        const n = Number(v);
        if (!Number.isFinite(n) || n < 0) throw new Error("remaining 必须是非负数字");
        out[k] = n;
      } else {
        const t = Date.parse(v);
        if (!Number.isFinite(t)) throw new Error(k + " 不是合法时间");
        out[k] = new Date(t).toISOString();
      }
    }
  }
  if ("note" in b) out.note = String(b.note ?? "").slice(0, 280);
  return out;
}

/* ---------------- 管理令牌 / 文档 ---------------- */
const tokenFile = join(DATA, "admin-token");
let ADMIN_TOKEN = process.env.SWITCHBOARD_ADMIN_TOKEN ?? null;
if (!ADMIN_TOKEN) {
  try { if (existsSync(tokenFile)) ADMIN_TOKEN = (await readFile(tokenFile, "utf8")).trim(); } catch {}
  if (!ADMIN_TOKEN) {
    ADMIN_TOKEN = (randomUUID() + randomUUID()).replace(/-/g, "");
    try { await mkdir(DATA, { recursive: true }); await writeFile(tokenFile, ADMIN_TOKEN + "\n"); } catch {}
  }
}
const FORCE_TOKEN = process.env.SWITCHBOARD_REQUIRE_TOKEN === "1";
const isLoopback = (req) => {
  const a = (req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
  return a === "127.0.0.1" || a === "::1";
};
/** 写操作/敏感读：本机放行；非本机或强制模式要求 x-sb-admin */
// 客户端标识：X-Switchboard-Client 或 UA 前缀；只用于本机回写文件名，不做鉴权。
function clientFromReq(req) {
  const h = req.headers["x-switchboard-client"];
  if (h) return String(h);
  const ua = (req.headers["user-agent"] || "external").toLowerCase();
  if (ua.includes("deepseek") || ua.includes("dsh")) return "dsh";
  if (ua.includes("opencode")) return "opencode";
  if (ua.includes("claude")) return "claude-code";
  return "external";
}

function guardAdmin(req, res) {
  if (!FORCE_TOKEN && isLoopback(req)) return true;
  if (req.headers["x-sb-admin"] === ADMIN_TOKEN) return true;
  json(res, 401, { error: { code: "unauthorized", message: "需要管理令牌：请求头 x-sb-admin；令牌在 Source/data/admin-token" } });
  return false;
}
/* ---------------- 试跑数据 ---------------- */
const latencyFile = join(DATA, "latency.json");
let latency = {};
try { if (existsSync(latencyFile)) latency = JSON.parse(await readFile(latencyFile, "utf8")); } catch {}
async function saveLatency() { try { await mkdir(DATA, { recursive: true }); await writeFile(latencyFile, JSON.stringify(latency, null, 2)); } catch {} }
const measuredTtfb = (key) => (typeof latency[key]?.ttfbMs === "number" ? latency[key].ttfbMs : null);

/* 主动探测的节流与冷却：探测是花钱/占额度的动作，必须受预算、频率、单模型冷却三道闸约束。
   - PROBE_MIN_GAP_MS：两次 probe-all 之间的全局最小间隔（请求频率限制）。
   - PROBE_KEY_COOLDOWN：同一模型两次探测之间的冷却；冷却期内的重复请求直接返回上次结果并标 fresh:false。
   - probe-all 串行执行（=1 并发），且 max_tokens=24（Token 限制），不问预算不探测（成本预算限制）。 */
const PROBE_MIN_GAP_MS = 30_000;
const PROBE_KEY_COOLDOWN = 60_000;
const probeState = { lastAllAt: 0, runs: 0, byKey: {} };
function probeAllowed() {
  const budget = settings.budget ?? {};
  const remaining = Number(budget.requestsPerDay ?? 0) > 0 ? Number(budget.requestsPerDay) - todayCount() : null;
  if (remaining != null && remaining <= 0) return { ok: false, reason: "今日请求预算已用尽，探测会挤占真实请求额度" };
  const since = Date.now() - probeState.lastAllAt;
  if (probeState.lastAllAt && since < PROBE_MIN_GAP_MS) return { ok: false, reason: `探测过于频繁，${Math.ceil((PROBE_MIN_GAP_MS - since) / 1000)}s 后重试` };
  return { ok: true };
}

/* ---------------- 决策记录 ---------------- */
const decisionsFile = join(DATA, "decisions.json");
let decisions = [];
try { if (existsSync(decisionsFile)) decisions = JSON.parse(await readFile(decisionsFile, "utf8")).slice(0, 300); } catch {}
let decisionsTimer = null, decisionsDirty = false;
function saveDecisionsSoon() {
  decisionsDirty = true;
  if (decisionsTimer) return;
  decisionsTimer = setTimeout(async () => {
    decisionsTimer = null;
    if (!decisionsDirty) return;
    decisionsDirty = false;
    try { await mkdir(DATA, { recursive: true }); await atomicJSON(decisionsFile, decisions.slice(0, 300)); } catch {}
  }, 400);
}
function addDecision(d) {
  if (d.kind === "request") cache.at = 0;
  // 大目录仅保留前列候选与实际落点，避免 300 条历史膨胀到数十 MB。
  if (d.candidates?.length > 32) {
    d.candidateCount = d.candidates.length;
    d.candidates = d.candidates.filter((c,i) => i < 32 || c.key === d.chosen);
  }
  decisions.unshift(d);
  decisions.length = Math.min(decisions.length, 300);
  saveDecisionsSoon();
}
/* 计数权威来源换成预算账本（reserve/commit 在 src/budget.mjs 内串行），
   budget-day.json 只保留给旧脚本读；todayCount() 现在是账本里的 reqDay。 */
const todayCount = () => budgetLedger.snapshot().reqDay;
function bumpBudgetDay() { /* 已废弃：请求数由预算账本的 commit/release 记账，不再单独 +1 */ }
// 上游流水 ts 可能是 epoch 秒/毫秒或 ISO 字符串，统一成 ISO 供前端 Date.parse。
function isoOf(v) {
  if (v == null) return null;
  if (typeof v === "number") return new Date(v < 1e12 ? v * 1000 : v).toISOString();
  const t = String(v);
  if (/^\d+$/.test(t)) { const n = Number(t); return new Date(n < 1e12 ? n * 1000 : n).toISOString(); }
  const d = Date.parse(t);
  return Number.isFinite(d) ? new Date(d).toISOString() : null;
}
/* 单一事实来源：预算账本的 reqDay 是今日请求数的权威计数（每次 commit/release 记账）。
   decisions 缓冲上限 300 条，只作调用历史，不参与预算计数——之前 Math.max(kept, count)
   把残留窗口下界和持久计数器混在一起，是计数被历史事件污染的根源。 */

/* ---------------- 最近记录 ---------------- */
const recentFile = join(DATA, "recent.json");
let recent = [];
try { if (existsSync(recentFile)) recent = JSON.parse(await readFile(recentFile, "utf8")).slice(0, 60); } catch {}
let recentTimer = null, recentDirty = false;
function saveRecentSoon() {
  recentDirty = true;
  if (recentTimer) return;
  recentTimer = setTimeout(async () => {
    recentTimer = null;
    if (!recentDirty) return;
    recentDirty = false;
    try { await mkdir(DATA, { recursive: true }); await atomicJSON(recentFile, recent); } catch {}
  }, 400);
}
function note(o) { recent.unshift({ at: new Date().toISOString(), ...o }); recent.length = Math.min(recent.length, 60); saveRecentSoon(); }
// 把延迟归因挂回 /api/recent 那条记录，前端 Activity 与 Analytics 才有「网关自己花了多少」。
function attachLatencyToRecent(d) {
  if (!d?.latency) return;
  const r = recent.find((x) => x.decisionId === d.id);
  if (!r) return;
  r.gwMs = d.latency.gwMs; r.upstreamTtfbMs = d.latency.upstreamTtfbMs; r.decideMs2 = d.latency.decideMs;
  saveRecentSoon();
}
const pct = (arr, p) => { if (!arr.length) return null; const a = [...arr].sort((x, y) => x - y); return +a[Math.min(a.length - 1, Math.floor((a.length - 1) * p))].toFixed(2); };

/* ---------------- 上游 ---------------- */
// 错误流可能一直保持连接，读取错误信息也要限时。
async function boundedText(up, ms = 3000) {
  let timer;
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => {
      up.body?.cancel().catch(() => {});
      reject(new Error(`上游错误响应体 ${ms}ms 内未结束，已放弃读取`));
    }, ms);
  });
  try { return await Promise.race([up.text(), guard]); }
  finally { clearTimeout(timer); }
}
function blocked(entry) {
  return !paidEnabled() && entry?.tier !== "free";
}

// 唯一的上游推理 POST 出口。每次发送前重读费率和回退规则，避免缓存过期或手选模型绕过。
async function dispatch(payload, signal) {
  const entry = lastCatalog?.entries.find(e => e.key === payload.model);
  if (!entry || blocked(entry)) throw Error("付费或未核价模型已停用");
  if (entry.placeholder || !entry.routable || entry.cooling) throw Error("该通道暂不可用");
  if (quotaPauses.get(entry.provider) > Date.now()) throw Error("渠道免费额度已用尽，等待恢复");
  return providers.dispatch(payload,signal);
}

function parseUntil(until, now = new Date()) {
  if (!until) return null;
  const m = /^(\d{1,2})-(\d{1,2})\s+(\d{1,2}):(\d{2})$/.exec(String(until).trim());
  if (!m) return null;
  const dt = new Date(now.getFullYear(), +m[1] - 1, +m[2], +m[3], +m[4]);
  if (now - dt > 60 * 864e5) dt.setFullYear(dt.getFullYear() + 1);
  return dt.toISOString();
}

let seed = new Map(), seedAt = 0;
async function loadSeed() {
  if (Date.now() - seedAt < 60_000) return seed;
  seedAt = Date.now(); seed = new Map();
  try {
    const raw = JSON.parse(await readFile(ROUTER_STATE, "utf8"));
    for (const [k, v] of Object.entries(raw.routing ?? {})) {
      if (!v || typeof v !== "object") continue;
      seed.set(k.includes(":") ? k.replace(":", "/") : k, {
        quality: num(v.quality), value: num(v.value), ttfbP50: num(v.ttfbP50),
        cacheRate: num(v.cacheRate), fbRate: num(v.fbRate), n: num(v.requests ?? v.n) ?? 0,
      });
    }
  } catch {}
  return seed;
}

/* ---------------- 健康（被动，来自真实请求） ---------------- */
const HEALTH_WINDOW = 20;
/* 半开重试：熔断后必须先有一次试探请求才可能恢复，否则「失败→排除→再也选不到→永远失败」死锁。
   默认 10 分钟（可用 SWITCHBOARD_HALF_OPEN_MS 覆盖，测试时置 0 立即半开）。 */
const HALF_OPEN_AFTER_MS = Number(process.env.SWITCHBOARD_HALF_OPEN_MS ?? 10 * 60 * 1000);
// 整个渠道的免费额度耗尽和单个模型故障分开处理，避免在同一通道连撞多个 429。
const quotaPauses = new Map();
for (const d of decisions) {
  for (const step of [...(d.failover?.history ?? []), { from: d.chosen, status: d.upstream?.status, reason: d.upstream?.reason, retryAt:d.upstream?.retryAt }]) {
    if (!step.from || step.status !== 429 || !/FreeUsageLimitError|free usage limit reached|渠道免费额度已用尽/i.test(step.reason)) continue;
    const provider = step.from.split("/")[0], until = Date.parse(step.retryAt) || (Date.parse(d.at) + 600000);
    if (until > Date.now() && !quotaPauses.has(provider)) quotaPauses.set(provider, until);
  }
}
function pauseIfLimited(entry, response, raw) {
  if (response.status !== 429 || !/FreeUsageLimitError|free usage limit reached/i.test(raw)) return false;
  const delay = response.headers.get("retry-after");
  const retry = Number(delay) || (Date.parse(delay)-Date.now())/1000 || 600;
  quotaPauses.set(entry.provider, Date.now() + Math.min(86400, Math.max(30, retry)) * 1000);
  cache.at = 0;
  return true;
}
function healthOf(key) {
  const rel = [];
  for (const d of decisions) {
    if (d.kind !== "request" || d.upstream?.clientCancel || !d.latency) continue;
    if (d.chosen === key) rel.push(d);
    else if (d.failover?.history?.some(h => h.from === key)) rel.push({ at: d.at, upstream: { ok: false } });
    if (rel.length >= HEALTH_WINDOW) break;
  }
  const n = rel.length;
  if (!n) return { state: "UNKNOWN", n: 0, ok: 0, lastAt: null, lastOk: null, checkedAt: new Date().toISOString() };
  const ok = rel.filter((d) => d.upstream?.ok).length;
  let streak = 0;
  for (const d of rel) { if (d.upstream?.ok) break; streak++; }
  const rate = ok / n;
  let state = "DEGRADED";
  let halfOpen = false;
  if (streak >= 3 || rate < 0.5) state = "UNAVAILABLE";
  else if (rate >= 0.9 && n >= 3) state = "HEALTHY";
  if (state === "UNAVAILABLE") {
    const lastFailMs = rel[0]?.at ? Date.now() - new Date(rel[0].at).getTime() : Infinity;
    if (Number.isFinite(lastFailMs) && lastFailMs >= HALF_OPEN_AFTER_MS) { state = "DEGRADED"; halfOpen = true; }
  }
  return { state, halfOpen, n, ok, rate: +rate.toFixed(2), streak, lastAt: rel[0].at, lastOk: rel.find((d) => d.upstream?.ok)?.at ?? null, checkedAt: new Date().toISOString() };
}

/* ---------------- 目录聚合 ---------------- */
let cache = { at: 0, payload: null };
async function buildCatalog(force = false) {
  if (!force && Date.now() - cache.at < 4000 && cache.payload) return cache.payload;
  const [directory,seeds] = await Promise.all([providers.catalog(force),loadSeed()]);
  const {state,usage,models,rates} = directory;
  const listed = Array.isArray(models.data);
  const now = new Date();
  const accounts = (state.accounts ?? []).map((a) => {
    const dead = a.session_dead === true;
    const remaining = a.credits_na ? null : a.credits;
    const planFree = /(?:^|\b)(free|trial|bonus)\b/i.test(String(a.plan ?? a.type ?? a.kind ?? ""));
    return {
      id: `${a.group}:${a.uid}`, provider: a.group, uid: a.uid,
      label: (a.nickname || "").trim() || a.uid,
      tier: planFree ? "free" : "credit",
      credits: remaining, unusable: a.credits_na ? null : a.unusable_credits,
      known: !a.credits_na, dead, disabled: !!a.disabled,
      cooling: !!a.cooling, coolUntil: parseUntil(a.until, now),
      reason: a.reason || a.session_dead_reason || a.balance_error || a.models_error || "",
      expiresAt:a.expires_at || null, checkinMessage: a.last_checkin_msg || "", syncedAt:a.synced_at,
      checkin: {...checkinInfo(a,state,now),automatic:!!a.last_checkin_auto},
      canRenew:a.can_renew??null,loginExpires:a.login_expires||null,renewedAt:a.renewed_at||null,
      renewalExtended:!!a.renew_extended,renewalError:a.renew_error||"",
      managed: !["kilo","oczen"].includes(a.group), importedAt:a.imported_at||null, waitingRenewal:!!a.waiting_renewal,
      creditUnit: a.credits_unit === "token" ? "tokens" : "积分",
      costIndex: creditCost(remaining, !a.credits_na),
      routable: !dead && !a.disabled,
      errCount: a.err_count ?? 0,
    };
  });
  const byProvider = new Map();
  for (const a of accounts) { if (!byProvider.has(a.provider)) byProvider.set(a.provider, []); byProvider.get(a.provider).push(a); }
  const resolvePool = (channel) => {
    const direct = byProvider.get(channel);
    if (direct) return direct;
    const alias = ALIAS[channel];
    if (alias && byProvider.get(alias)) return byProvider.get(alias);
    for (const [prov, pool] of byProvider) if (prov.startsWith(channel.slice(0, 5)) || channel.startsWith(prov.slice(0, 5))) return pool;
    return [];
  };

  const localUsage=budgetLedger.snapshot();
  const total = fixtureMode ? usage.token ?? {} : {requests:localUsage.reqDay,total:localUsage.tokensDay};
  const cacheRateAll = (total.cr_cov ?? 0) > 0 ? (total.cr ?? 0) / total.cr_cov : null;

  const history = Array.isArray(total.by_model) ? total.by_model : [];
  // 旧的自建兼容上游可以只提供历史目录。本机必须使用当次认证成功的模型清单。
  const rows = listed ? liveModels(models.data, history) : strictRates ? [] : history;
  const entries = rows.map((u) => {
    const key = `${u.channel}/${u.model}`;
    const pool = resolvePool(u.channel);
    const s = seeds.get(key) ?? {};
    const until = quotaPauses.get(u.channel);
    const paused = until > Date.now();
    const isFree = directory.free.has(key) || (!strictRates && /[-:]free$/i.test(u.model));
    const tier = isFree ? "free" : "credit";
    const cr = u.cr ?? 0, cov = u.cr_cov ?? 0;
    const credit = pool.reduce((acc, a) => (a.known ? acc + (a.credits ?? 0) : acc), 0);
    const costIndex = tier === "free" ? 0 : creditCost(credit / Math.max(1, pool.length), pool.some((a) => a.known));
    const quality = s.quality ?? 60;
    const value = clamp(quality - 0.5 * costIndex);
    const ttfb = s.ttfbP50 ?? measuredTtfb(key);
    return {
      key, provider: u.channel, id: u.model, family: u.model.replace(/(?:-free|:free)$/i, ""),
      multiplier: rates.get(key) ?? null,
      tier, freeSignal: isFree ? (strictRates ? "explicit-zero" : "named") : "none",
      capabilities: capabilities(u.live, inferCapabilities(u.model)),
      quality, value, reliability: wilson(u.requests ?? 0, 0), speed: speedScore(ttfb),
      cacheEfficiency: cov > 0 ? +(cr / cov).toFixed(4) : null,
      costIndex, n: u.requests ?? 0, requests: u.requests ?? 0,
      tokens: fixtureMode ? (u.pt ?? 0) + (u.ct ?? 0) : localUsage.byModel[key] ?? 0, ttfbP50: ttfb, ttfbMeasured: measuredTtfb(key) != null,
      accounts: pool.map((a) => a.id), routable: pool.length === 0 ? true : pool.some((a) => a.routable),
      why: null,
      health: healthOf(key),
      cooling: paused || (pool.length > 0 && !pool.some(a => a.routable && !a.cooling)),
      coolUntil: paused ? new Date(until).toISOString() : pool.filter(a => a.routable && a.coolUntil).map(a => a.coolUntil).sort()[0],
    };
  });

  for (const e of entries) if (!e.routable) e.why = e.accounts.length ? "全部账号不可用" : "上游直连";

  for (const [prov, pool] of byProvider) {
    const aliasedTo = Object.entries(ALIAS).find(([, v]) => v === prov)?.[0];
    if (entries.some((e) => e.provider === prov || e.provider === aliasedTo)) continue;
    const credit = pool.reduce((acc, a) => (a.known ? acc + (a.credits ?? 0) : acc), 0);
    if (!pool.some((a) => a.known)) continue;
    const costIndex = creditCost(credit / Math.max(1, pool.length), true);
    entries.push({
      key: `${prov}/(无用量记录)`, provider: prov, id: "(无用量记录)", family: "unknown",
      tier: "credit", freeSignal: "none", capabilities: { vision: null, reasoning: null, coding: null, tools: null, contextLength: null },
      quality: 50, value: clamp(50 - 0.5 * costIndex), reliability: 0.5, speed: 0.5,
      cacheEfficiency: null, costIndex, n: 0, requests: 0, tokens: 0, ttfbP50: null, ttfbMeasured: false,
      accounts: pool.map((a) => a.id), routable: pool.some((a) => a.routable),
      why: null, placeholder: true, health: { state: "UNKNOWN", n: 0 }, cooling: pool.some((a) => a.cooling),
    });
  }

  const p = weightsFor(settings.policy);
  for (const e of entries) e.score = +composite(e, p).toFixed(1);
  entries.sort((a, b) => Number(blocked(a)) - Number(blocked(b)) || b.score - a.score);

  const payload = {
    generatedAt: new Date().toISOString(),
    management: directory.management,
    limited: [...quotaPauses].filter(([,until])=>until>Date.now()).map(([provider,until])=>({provider,until:new Date(until).toISOString()})),
    source: { mode:fixtureMode?"test":"standalone",version:"0.3",since:usage.recorded_since??null,
      online: (listed && models.data.length>0) || (!strictRates && history.length > 0),
      problem: directory.issues?.join(" · ") || (listed && models.data.length ? null : "模型清单不可用"),
      verifiedFree: entries.filter(e => e.freeSignal === "explicit-zero").length },
    policy: settings.policy, profiles: PROFILES, virtual: VIRTUAL_LIST.map(v => v.id),
    budget: budgetLine(),
    timeouts: { ...settings.timeouts },
    totals: {
      credits: accounts.reduce((s, a) => s + (a.credits ?? 0), 0),
      accounts: accounts.length, usable: accounts.filter((a) => a.routable).length,
      dead: accounts.filter((a) => a.dead).length,
      requests: total.requests ?? 0, tokens: total.total ?? 0, cacheRate: cacheRateAll,
    },
    accounts, entries: entries.map((e) => ({ ...e, benchScore: benchScoreOf(e.key) })),
  };
  cache = { at: Date.now(), payload };
  return payload;
}
const BENCH = (() => { try { return JSON.parse(readFileSync(join(DATA, "bench.json"), "utf8")); } catch { return null; } })();
function benchScoreOf(key, cls) { if (!BENCH?.models) return null; const m = BENCH.models.find((x) => x.model === key); if (!m) return null; const tasks = BENCH.ids ? BENCH : null; return m.score; }
function composite(e, w) { const b = benchScoreOf(e.key); const q = b == null ? e.quality : (0.5 + 0.5 * b) * 1; return w.q * q + w.v * e.value + w.r * 100 * e.reliability + w.s * 100 * e.speed; }
/**
 * OmniRoute 式可解释打分：九个独立因子相乘，每个因子 [0,1]；硬否定直接置 0。
 * 相比加权和，乘法让任一关键短板单独把候选拉到 0，不会被其它高分掩盖；
 * UNKNOWN 保持中性 0.5，不编造数据。
 */
const FACTOR_KEYS = ["capability", "allocation", "health", "reliability", "latency", "preference", "cost", "quota", "circuit"];
function scoreFactors(e, w, req = {}) {
  const f = {};
  const cap = e.capabilities ?? {};
  const unknown = (v) => v == null ? 0.5 : (v ? 1 : 0);
  const capability = [unknown(cap.tools), unknown(cap.vision), unknown(cap.json), unknown(cap.reasoning), unknown(cap.coding)]
    .filter((_, i) => [req.tools, req.vision, req.json, req.reasoning, req.coding][i]);
  f.capability = capability.length ? capability.reduce((a, b) => a * b, 1) : 1;
  f.allocation = e.routable ? 1 : 0;
  const hs = { HEALTHY: 1, DEGRADED: 0.55, UNKNOWN: 0.5, COOLDOWN: 0, UNAVAILABLE: 0 };
  // 半开试探只是「恢复通道」，不该抢健康模型的位次（否则每 10 分钟就白撞一次已知故障的上游）
  f.health = e.health?.halfOpen ? 0.35 : (hs[e.health?.state] ?? 0.5);
  f.reliability = clamp((e.reliability ?? 0.5) * 100 / 100);
  f.latency = clamp(e.speed ?? 0.5);
  const prefer = w.prefer ? (cap[w.prefer] === true ? 1 : cap[w.prefer] == null ? 0.6 : 0.5) : 1;
  f.preference = prefer;
  f.cost = clamp(1 - (e.costIndex ?? 50) / 100);
  f.quota = w.freeOnly ? (e.tier === "free" ? 1 : 0) : (e.tier === "free" ? 1 : 0.85);
  f.circuit = e.cooling ? 0 : 1;
  const denials = [];
  if (f.allocation === 0) denials.push("不可路由");
  if (f.health === 0) denials.push("健康熔断");
  if (f.circuit === 0) denials.push("冷却中");
  if (f.capability === 0) denials.push("能力不满足");
  if (f.quota === 0) denials.push("策略排除");
  const product = FACTOR_KEYS.reduce((a, k) => a * f[k], 1);
  const factorMap = Object.fromEntries(FACTOR_KEYS.map((k) => [k, +f[k].toFixed(4)]));
  // 归一化到 0..100 供 UI 展示，保留 product 原值供审计
  const score = +(product * 100).toFixed(2);
  return { score, factors: factorMap, product: +product.toFixed(6), denied: denials, reasons: denials.length ? denials : FACTOR_KEYS.filter((k) => f[k] < 0.75).map((k) => `${k}=${factorMap[k]}`) };
}
function weightsFor(policy) { const ov = settings.weights?.[policy]; return ov ? { ...(PROFILES[policy] ?? PROFILES.smart), ...ov } : (PROFILES[policy] ?? PROFILES.smart); }

/* ---------------- 轻量任务分类（纯本地规则，不调模型） ---------------- */
function classifyTask(messages) {
  const text = (messages ?? [])
    .filter((m) => m.role === "user")
    .map((m) => (typeof m.content === "string" ? m.content : (m.content ?? []).map((p) => p.text ?? "").join("")))
    .join("\n")
    .slice(0, 4000)
    .toLowerCase();
  const rules = [
    ["vision", /(图片|截图|看图|识别|image|screenshot|photo|ocr|像素)/, 0.7],
    ["coding", /(代码|函数|报错|bug|单元测试|重构|commit|typescript|python|javascript|api 设计|写个脚本|修一下|编译|stack trace)/, 0.65],
    ["reasoning", /(推理|证明|分析|为什么|比较|权衡|架构|规划|策略|多步|复杂|设计一个)/, 0.6],
  ];
  let best = { label: "chat", confidence: 0.4, hint: null };
  for (const [label, re, conf] of rules) if (re.test(text) && conf > best.confidence) best = { label, confidence: conf, hint: label };
  return best;
}
/* ---------------- 决策：硬过滤 → 打分 → 选出 ---------------- */
function hardFilter(entry, req) {
  if (entry.placeholder) return "无用量记录，无可用模型";
  if (!entry.routable) return "账号全部不可用";
  if (entry.health.state === "UNAVAILABLE") return "近期连续失败";
  if (entry.cooling) {
    const until = entry.coolUntil ? new Date(entry.coolUntil).getTime() : NaN;
    if (!Number.isNaN(until) && until > Date.now()) {
      const h = Math.max(0.1, (until - Date.now()) / 3600e3);
      return `上游冷却中（最早约 ${h.toFixed(1)}h 后解冻，现在发也会 503）`;
    }
    return "上游冷却中（无解冻时间）";
  }
  if (req.tools && entry.capabilities.tools === false) return "不支持工具调用";
  if (req.vision && entry.capabilities.vision === false) return "不支持图像输入";
  if (req.json && entry.capabilities.json === false) return "不支持结构化输出";
  if (req.minContext && entry.capabilities.contextLength != null && entry.capabilities.contextLength < req.minContext) {
    return `上下文不足（${entry.capabilities.contextLength} < ${req.minContext}）`;
  }
  return null;
}

function decide(cat, { virtual, policy, req }) {
  const pol = weightsFor(policy);
  const candidates = [];
  const pool = cat.entries;
  for (const e of pool) {
    const paidBlocked = blocked(e);
    const excluded = hardFilter(e, req)
      ?? (pol.freeOnly && e.tier !== "free" ? "FREE 策略排除付费资源" : null)
      ?? (paidBlocked ? "预算开关关闭了付费资源" : null);
    const scored = +composite(e, pol).toFixed(1);
    const scoredFactors = scoreFactors(e, pol, req);
    // 最终排序分 = 归一化加权分 × 门控因子（能力/健康/额度/冷却/可路由），
    // 任一硬否定把分数直接拉到 0，不被其它维度的加权和掩盖。
    const gates = scoredFactors.factors.allocation * scoredFactors.factors.capability * scoredFactors.factors.health * scoredFactors.factors.quota * scoredFactors.factors.circuit * scoredFactors.factors.preference;
    const finalScore = +(Math.max(0, scored / 400) * gates * 100).toFixed(2);
    candidates.push({
      key: e.key, tier: e.tier, score: finalScore, weightedScore: scored, excluded,
      scoreFactor: scoredFactors.score, factors: scoredFactors.factors, gates,
      factorReasons: scoredFactors.reasons, scoreDenied: scoredFactors.denied,
      capabilityUnknown: Object.entries(e.capabilities ?? {}).filter(([k, v]) => v == null && k !== "contextLength").map(([k]) => k),
      health: e.health?.state ?? "UNKNOWN",
      halfOpen: Boolean(e.health?.halfOpen),
    });
    if (e.health?.halfOpen) candidates[candidates.length - 1].note = `熔断已过 ${Math.round(HALF_OPEN_AFTER_MS / 60000)} 分钟，按半开试探放行（失败会立刻重新熔断）`;
  }
  candidates.sort((a, b) => (a.excluded ? 1 : 0) - (b.excluded ? 1 : 0) || b.score - a.score);
  const eligible = candidates.filter((c) => !c.excluded);
  const chosen = eligible[0] ?? null;
  const reason = chosen
    ? `${pol.label} 下 ${eligible.length} 个候选参与排序，${chosen.key} 得分最高（${chosen.score}）；因子：${(chosen.factorReasons ?? []).slice(0, 3).join("、") || "全部因子 ≥0.75"}`
    : "没有通过硬过滤的候选模型";
  return { virtual, policy, label: pol.label, requirements: req, candidates, chosen: chosen?.key ?? null, eligible: eligible.length, reason };
}

/* ---------------- 试跑 ---------------- */
async function probeEntry(entry, { force = false } = {}) {
  if (blocked(entry)) return { ok: false, status: 403, error: "仅允许已核价的免费模型" };
  const checkedAt = new Date().toISOString();
  const prev = probeState.byKey[entry.key];
  const age = prev ? Date.now() - new Date(prev.checkedAt).getTime() : null;
  const ban = probeState.restricted?.[entry.key];
  if (ban && Date.now() < ban.until) {
    const last = prev ?? { key: entry.key, ok: false, status: ban.status, ttfbMs: null, totalMs: null, credit: null, error: ban.reason };
    return { ...last, fresh: false, ageMs: age ?? null, restrictedUntil: new Date(ban.until).toISOString(), note: `上游风控封禁中（${ban.reason.slice(0, 60)}），不再主动探测，到期前仅保留被动数据` };
  }
  if (!force && prev && age != null && age < PROBE_KEY_COOLDOWN) {
    return { ...prev, fresh: false, ageMs: age, note: `冷却中（上次探测 ${Math.round(age / 1000)}s 前），复用结果` };
  }
  const t0 = Date.now();
  const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), 45_000);
  const payload = { model: entry.key, messages: [{ role: "user", content: "Reply OK" }], max_tokens: 192,
    stream: true, stream_options: { include_usage: true } };
  const hold = budgetLedger.reserve({ client: "Switchboard Probe", model: entry.key, estTokens: estimateTokens(payload) });
  if (!hold.ok) { clearTimeout(timer); return { ok: false, status: 429, error: "试跑超出预算", key: entry.key }; }
  let ok = false, status = 0, ttfb = null, tail = "", usage = null;
  try {
    const up = await dispatch(payload, ac.signal);
    status = up.status;
    if (up.ok && up.body) {
      usage = await relay({ body: up.body, payload, meta: { protocol: "chat" }, state: {},
        start() { ttfb = Date.now() - t0; }, write() {} });
      hold.commit(usage.total_tokens, usage);
      ok = true;
    } else {
      const raw = await boundedText(up);
      tail = pauseIfLimited(entry, up, raw) ? "渠道免费额度已用尽，等待恢复" : safeError(raw, up.status);
    }
  } catch (e) {
    status = ac.signal.aborted ? 504 : 502;
    tail = ac.signal.aborted ? "超时 45s" : String(e.message);
  } finally {
    clearTimeout(timer);
    if (!hold.settled) hold.release({ countRequest: true });
    cache.at = 0;
  }
  const credit = usage?.credit ?? null;
  const totalMs = Date.now() - t0;
  if (ok && ttfb != null) { latency[entry.key] = { ttfbMs: ttfb, measuredAt: checkedAt, n: (latency[entry.key]?.n ?? 0) + 1 }; await saveLatency(); cache.at = 0; }
  const result = { key: entry.key, ok, status, ttfbMs: ttfb, totalMs, tokens: usage?.total_tokens, credit, checkedAt, fresh: true, ageMs: 0, error: ok ? null : tail.slice(0, 200) };
  /* 上游反爬/风控会把「主动探测」当成异常调用并封号（实测 raccoon 返回 200109「检测到异常调用或非官方客户端访问」）。
     一旦命中，就把该模型拉入 6 小时探测封禁，后续只复用旧结果、不再探测；至少让它自己恢复，而不是继续加压。 */
  if (!ok && (status === 429 || /异常调用|非官方客户端|200109/.test(tail))) {
    probeState.restricted = probeState.restricted ?? {};
    const until = Date.now() + 6 * 3600_000;
    probeState.restricted[entry.key] = { at: checkedAt, until, status, reason: tail.slice(0, 160) };
    result.restrictedUntil = new Date(until).toISOString();
    result.note = "上游风控命中，已暂停该模型主动探测 6 小时（仅保留被动监测）";
  } else if (probeState.restricted?.[entry.key]) {
    delete probeState.restricted[entry.key];
  }
  probeState.byKey[entry.key] = result;
  return result;
}

let lastCatalog = null;
const origBuildCatalog = buildCatalog;
async function buildCatalogTracked(force) { const c = await origBuildCatalog(force); lastCatalog = c; return c; }

/* ---------------- Anthropic ↔ OpenAI（实现见 protocol.mjs） ---------------- */
import { anthropicToChat, chatToAnthropic } from "./protocol.mjs";

/* ---------------- HTTP ---------------- */
const MIME = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json; charset=utf-8" };
const json = (res, code, body) => { const b = JSON.stringify(body); res.writeHead(code, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(b), "cache-control": "no-store" }); res.end(b); };
async function serveStatic(res, file) {
  try {
    const b = await readFile(file);
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream", "cache-control": "no-cache" });
    res.end(b);
  } catch { json(res, 404, { error: "not found", file }); }
}
const readBody = async (req, limit = 32 * 1024 * 1024) => {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > limit) throw Object.assign(Error("请求体过大"), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
};

function safeError(text, status) {
  let raw;
  try { raw = JSON.parse(text).error; } catch {}
  if (status === 429) return "上游请求过于频繁，请稍后重试";
  const msg = String(raw?.message ?? raw?.code ?? raw ?? ("上游 HTTP " + status));
  return msg.replace(/(?:Bearer\s+|sk-|ww-)[^\s"']+/gi, "***").slice(0, 240);
}

async function runChat({ entry, payload, res, meta }) {
  const started = Date.now(), ac = new AbortController();
  const firstMs = Number(settings.timeouts.firstByteMs ?? 8000);
  const totalMs = Number(settings.timeouts.totalMs ?? UPSTREAM_TIMEOUT);
  const bodyMs = Number(settings.timeouts.nonStreamMs ?? 60000);
  const state = {};
  let abortedBy, bodyTimer, ttfbMs = null, bytes = 0;
  const stop = reason => { abortedBy ??= reason; ac.abort(); };
  const totalTimer = setTimeout(() => stop("总时长超时 " + totalMs + "ms"), totalMs);
  const firstTimer = setTimeout(() => stop("首字节超时 " + firstMs + "ms"), firstMs);
  const onClose = () => { if (!res.writableEnded) stop("客户端断开"); };
  res.once("close", onClose);
  const finish = (status, data) => {
    const ms = Date.now() - started, ok = status === 200;
    note({ key: entry.key, model: entry.id, decisionId: meta.decisionId, reason: data.error ?? meta.reason,
      stream: !!payload.stream, ok, ms, status, tokens: data.usage?.total_tokens ?? null, partial: data.partial });
    return { ok, status, ms, ttfbMs, bytes, upstreamModel: state.model, ...data };
  };
  const selected = () => {
    res.setHeader("x-switchboard-model", encodeURI(entry.key));
    res.setHeader("x-switchboard-policy", meta.policy);
    res.setHeader("x-switchboard-request-id", meta.decisionId);
    res.setHeader("x-switchboard-tier", entry.tier);
  };
  try {
    if (res.destroyed) stop("客户端断开");
    const up = await dispatch(payload, ac.signal);
    ttfbMs = Date.now() - started;
    if (!up.ok) {
      clearTimeout(firstTimer);
      const raw = await boundedText(up).catch(() => "");
      const exhausted = pauseIfLimited(entry, up, raw);
      return finish(up.status, { retryAt:exhausted?new Date(quotaPauses.get(entry.provider)).toISOString():undefined, error: exhausted ? "渠道免费额度已用尽，等待恢复" : safeError(raw, up.status) });
    }
    if (!payload.stream) {
      clearTimeout(firstTimer);
      bodyTimer = setTimeout(() => stop("响应体超时 " + bodyMs + "ms"), bodyMs);
      const parsed = await up.json();
      const choice = parsed?.choices?.[0];
      if (parsed?.error || !hasAnswer(choice?.message) || choice.finish_reason === "error")
        return finish(502, { error: "上游未返回可见答案或工具调用" });
      const usage = normalizeUsage(parsed.usage, payload, JSON.stringify(choice.message));
      state.model = parsed.model;
      const reply = meta.protocol === "messages" ? chatToAnthropic({ ...parsed, usage }, meta.echoModel, meta.echoModel)
        : meta.protocol === "responses" ? RESP.responseObject({ ...parsed, usage }, meta.echoModel, meta.responseBody, null,
          choice.finish_reason === "length" ? "incomplete" : "completed")
        : { ...parsed, usage };
      selected();
      bytes = Buffer.byteLength(JSON.stringify(reply));
      json(res, 200, reply);
      return finish(200, { usage });
    }
    const usage = await relay({ body: up.body, payload, meta, state,
      start() {
        clearTimeout(firstTimer);
        ttfbMs = Date.now() - started;
        selected();
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" });
      },
      write(frame) { bytes += Buffer.byteLength(frame); res.write(frame); },
    });
    res.end();
    return finish(200, { usage });
  } catch (e) {
    const clientCancel = abortedBy === "客户端断开" || (res.destroyed && !res.writableEnded);
    const error = abortedBy ?? (e instanceof SyntaxError ? "上游 JSON 不完整" : String(e.message).slice(0, 200));
    const partial = res.headersSent && bytes > 0;
    let errorFrame = false;
    if (res.headersSent && !clientCancel && !res.writableEnded) {
      try { state.fail?.(error); errorFrame = true; } finally { res.end(); }
    }
    return finish(clientCancel ? 499 : abortedBy ? 504 : 502, { clientCancel, partial, errorFrame, error });
  } finally {
    clearTimeout(totalTimer); clearTimeout(firstTimer); clearTimeout(bodyTimer);
    res.off("close", onClose);
  }
}

function noRoute(res, trace, dctx) {
  const excluded = (trace.candidates ?? []).filter((c) => c.excluded);
  const unknownModel = !trace.virtual && (!trace.candidates || trace.candidates.length === 0);
  if (unknownModel) {
    addDecision({ ...dctx, upstream: { ok: false, status: 404 }, error: trace.reason });
    return json(res, 404, { error: { code: "no_route", message: trace.reason } });
  }
  const top = excluded.slice(0, 3).map((c) => ({ key: c.key, reason: c.excluded }));
  const body = {
    error: {
      code: "no_eligible_model",
      message: `当前没有可用候选（${excluded.length}/${trace.candidates.length} 被排除）：${top.map((t) => `${t.key} → ${t.reason}`).join("；")}`,
      retryable: true,
      retryAfterMs: 30000,
      excluded: top,
      policy: trace.policy ?? null,
    },
  };
  addDecision({ ...dctx, upstream: { ok: false, status: 503 }, error: `无可用候选：${top.map((t) => `${t.key}=${t.reason}`).join(" | ")}` });
  if (res.setHeader) res.setHeader("retry-after", "30");
  return json(res, 503, body);
}
// OmniRoute providerFailover 三约束：认证/权限/请求格式错误绝不换模型；
// 会话钉住请求（x-session-id / x-sb-sticky）固定目标；仅首个响应字节前可切换。
const NON_FAILOVER_ERROR = /unauthoriz|forbidden|invalid[_ -]?api[_ -]?key|authentication|permission|invalid[_ -]?request|bad[_ -]?request/i;
function failoverAllowed(result, res, policy, req) {
  /* 客户端取消（人点了停止）绝不能再拿资源去撞下一个模型：那不是故障，是用户的意愿。 */
  if (result.clientCancel || res.destroyed) return false;
  if (result.ok || res.headersSent || result.bytes > 0 || policy === MANUAL) return false;
  if (req.headers["x-session-id"] || req.headers["x-sb-sticky"]) return false;
  if ([400, 401, 403, 422].includes(result.status) || NON_FAILOVER_ERROR.test(String(result.error ?? ""))) return false;
  return true;
}

async function handleCompletion(req, res, isAnthropic, responses = false, managed = null) {
  const tReq = process.hrtime.bigint();
  const raw = await readBody(req);
  let body; try { body = JSON.parse(raw); } catch { return json(res, 400, { error: { code: "invalid_json", message: "请求体不是合法 JSON" } }); }
  if (!body || typeof body !== "object" || Array.isArray(body) || (body.stream != null && typeof body.stream !== "boolean"))
    return json(res, 400, { error: { code: "invalid_request", message: "请求体或 stream 格式错误" } });
  const requestedModel = String(body.model ?? "auto");
  if (managed) {
    if (managed.broken || !freeLock || !strictRates)
      return json(res, 503, { error: { code: "managed_route_disabled", message: "客户端专用入口需要有效配置和已核价的免费路由" } });
    body.model = managed.model;
  }
  // Claude Code 等 Anthropic 客户端传官方模型名：映射为 SMART 决策，真实模型由网关选择
  const modelName = managed?.model ?? (requestedModel.startsWith("claude-") ? "auto" : requestedModel);
  let virtual = Object.hasOwn(VIRTUAL, modelName) ? VIRTUAL[modelName] : null;
  let policy = modelName === "auto" ? settings.policy : virtual ?? MANUAL;

  if (virtual === "ORCHESTRATE") return json(res,400,{error:{code:"task_mode_disabled",message:"此网关仅处理模型请求"}});
  let chat;
  try { chat = responses ? RESP.toChat(body) : isAnthropic ? anthropicToChat(body) : { ...body }; }
  catch { return json(res, 400, { error: { code: "invalid_request", message: "消息或工具格式错误" } }); }
  if (!Array.isArray(chat.messages) || !chat.messages.length || chat.messages.some(m => !m?.role || (m.content != null && typeof m.content !== "string" && !Array.isArray(m.content))))
    return json(res, 400, { error: { code: "invalid_messages", message: "缺少有效消息" } });
  if (chat.stream) chat.stream_options = { ...(chat.stream_options ?? {}), include_usage: true };
  const reqs = {
    tools: Array.isArray(chat.tools) && chat.tools.length > 0,
    vision: modelName === "auto-vision" || JSON.stringify(chat.messages ?? []).includes('"image_url"') || JSON.stringify(body.messages ?? []).includes('"type":"image"'),
    json: chat.response_format?.type === "json_object" || chat.response_format?.type === "json_schema",
  };
  // 轻量本地任务分类（不额外调用模型）：只影响 auto 的「弱提示」，不改变硬过滤
  const taskClass = classifyTask(chat.messages ?? []);
  if (virtual && modelName === "auto" && policy === "smart" && taskClass.confidence >= 0.6 && taskClass.label !== "chat") {
    const mapped = { coding: "auto-coding", reasoning: "auto-reasoning", vision: "auto-vision" }[taskClass.label];
    if (mapped && VIRTUAL[mapped]) { virtual = mapped; policy = VIRTUAL[mapped]; }
  }

  const cat = await buildCatalogTracked();
  if (res.destroyed) return;
  if (!cat.source.online) {
    res.setHeader("retry-after", "4");
    return json(res, 503, { error: { code: "upstream_unavailable", message: "模型目录不可用，请检查网络或同步已登录账号", retryable: true } });
  }
  const tDecide = process.hrtime.bigint();
  let trace;
  let entry;
  if (virtual) {
    trace = decide(cat, { virtual: modelName, policy, req: reqs });
    entry = trace.chosen ? cat.entries.find((e) => e.key === trace.chosen) : null;
  } else {
    entry = cat.entries.find((e) => e.key === modelName || e.id === modelName);
    trace = {
      virtual: null, policy: MANUAL, label: "手工指定",
      requirements: reqs, chosen: entry?.key ?? null, eligible: entry ? 1 : 0,
      reason: entry ? "用户显式指定，不做替换" : `未知模型 ${modelName}`,
      candidates: entry ? [{ key: entry.key, tier: entry.tier, score: entry.score, excluded: null }] : [],
    };
  }
  const decideMs = Number(process.hrtime.bigint() - tDecide) / 1e6;
  // 客户端归因：优先显式头，其次 UA 识别（claude/opencode/dsh/curl/浏览器）
  const identity = managed?.name || req.headers["x-client"] || req.headers["x-switchboard-client"];
  const rawUa = String(identity || req.headers["user-agent"] || "unknown");
  const client = Object.hasOwn(Object.prototype, rawUa.slice(0, 40)) ? "external"
    : identity ? rawUa.slice(0, 40)
    : /codex/i.test(rawUa) ? "Codex"
    : /claude-cli|claude-code/i.test(rawUa) ? "Claude Code"
    : /anthropic/i.test(rawUa) ? "Anthropic SDK"
    : /opencode/i.test(rawUa) ? "OpenCode"
    : /dsh|cordis/i.test(rawUa) ? "DSH"
    : /curl/i.test(rawUa) ? "curl" : rawUa.slice(0, 40);
  const protocol = responses ? "responses" : isAnthropic ? "messages" : "chat";
  const dctx = { id: randomUUID(), at: new Date().toISOString(), kind: "request", model: modelName, protocol,
    stream: !!chat.stream, planned: trace.chosen, client, clientRoute: managed?.id, routeRevision: managed?.revision, decideMs: +decideMs.toFixed(2), taskClass, ...trace };
  if (entry && blocked(entry)) {
    addDecision({ ...dctx, chosen: null, upstream: { ok: false, status: 403 }, error: "模型未通过免费核验" });
    return json(res, 403, { error: { code: "price_not_verified", message: "仅允许已核价的免费模型，请使用 auto-free" } });
  }

  if (!entry) {
    const d = noRoute(res, trace, dctx);
    return d;
  }

  if(quotaPauses.get(entry.provider)>Date.now()){
    const seconds=Math.ceil((quotaPauses.get(entry.provider)-Date.now())/1000);
    res.setHeader("retry-after",String(seconds));
    return json(res,429,{error:{code:"free_limit",message:"该渠道免费额度暂时用尽，请等待恢复或切回 auto-free。",retryable:true}});
  }
  chat.model = entry.key;
  const payload = chat;
  const meta = { protocol, includeUsage: body.stream_options?.include_usage === true, responseBody: responses ? body : null, echoModel: requestedModel, policy, reason: trace.reason, decisionId: dctx.id };
  /* 预算预留：动手之前先占位。旧实现是「请求完再 +1 计数」，并发时 20 个请求能一起越过上限；
     预留把「进行中」也算进去，超额直接 429 并写进决策（可追溯是谁被哪条作用域拦的）。 */
  const rsv = budgetLedger.reserve({ client, model: entry.key, estTokens: estimateTokens(payload) });
  if (!rsv.ok) {
    addDecision({ ...dctx, upstream: { ok: false, status: 429 }, budget: rsv, error: `预算拒绝（${rsv.scope}）` });
    return json(res, 429, {
      error: {
        code: "budget_exceeded",
        scope: rsv.scope,
        limit: rsv.limit,
        used: rsv.used,
        requested: rsv.requested,
        message: `预算拒绝：${rsv.scope}（已用 ${rsv.used} + 本次预留 ${rsv.requested} > 上限 ${rsv.limit}）`,
      },
    });
  }
  let result = await runChat({ entry, payload, res, meta });
  let upstreamTime = result.ms;

  // 安全故障转移：仅在未写出任何字节、非手工指定、且还有候选时
  if (failoverAllowed(result, res, policy, req)) {
    // 最多再试 2 个候选：半开试探放行的免费模型失败时，只看「下一个」容易直接落空（实测 auto 会回 503）
    const alts = trace.candidates.filter(c => !c.excluded && c.key !== entry.key);
    const tried = [];
    for (const c of alts) {
      if (tried.length >= 2 || !failoverAllowed(result, res, policy, req)) break;
      const alt = cat.entries.find((e) => e.key === c.key);
      if (!alt || quotaPauses.get(alt.provider) > Date.now()) continue;
      const next = rsv.retarget(alt.key);
      if (!next.ok) continue;
      tried.push({ from: entry.key, to: alt.key, status: result.status, retryAt:result.retryAt, reason: result.error ?? String(result.status) });
      chat.model = alt.key;
      const r2 = await runChat({ entry: alt, payload: chat, res, meta });
      upstreamTime += r2.ms;
      entry = alt; result = r2;
      if (r2.ok) break;
    }
    if (tried.length) dctx.failover = { ...tried[tried.length - 1], attempts: tried.length, history: tried };
  }
  /* 结算：成功按上游真实 usage 落账（流式末帧的 usage 也在 result.usage 里）；
     失败只记一次请求数、token 不记——上游确实被调用过，但没产出内容。 */
  if (result.ok) {
    const done = rsv.commit(result.usage?.total_tokens ?? null, result.usage);
    dctx.budget = { reserved: rsv.est, charged: done?.tokens ?? null, estimated: done?.estimated ?? null };
  } else {
    rsv.release({ countRequest: true });
    dctx.budget = { reserved: rsv.est, charged: 0, released: true };
  }
  dctx.upstream = { input: result.usage?.prompt_tokens, output: result.usage?.completion_tokens, estimated: result.usage?.estimated, splitEstimated: result.usage?.split_estimated,
    ok: result.ok, status: result.status, retryAt:result.retryAt, ms: result.ms ?? null, ttfbMs: result.ttfbMs ?? null, tokens: result.usage?.total_tokens ?? null, model: result.upstreamModel ?? null, mapped: Boolean(result.upstreamModel && result.upstreamModel !== entry.key && result.upstreamModel !== entry.id),
    /* 断流审计：partial=客户端已经看到内容；bytes=实际写出去的字节；errorFrame=有没有如实告知客户端。
       §5 要求「明确区分尚未输出 / 已产生部分输出」，这一行就是那个区分在记录里的落点。 */
    bytes: result.bytes ?? 0, partial: Boolean(result.partial), errorFrame: result.errorFrame ?? null,
    /* 用户取消（人点了停止）与超时必须能在记录里分开看：clientCancel=true 表示这是意愿，不是上游故障。 */
    clientCancel: Boolean(result.clientCancel), reason: result.ok ? null : (result.error ? String(result.error).slice(0, 200) : null) };
  /* 延迟归因：totalMs 是客户端视角的整段耗时；upstreamMs 是同一次上游调用（含供应商排队）耗时；
     gwMs 只是「网关自己加的」那部分（解析、决策、写回），供应商延迟不计入——否则统计口径会把上游算成我们的锅。 */
  {
    const totalMs = Number(process.hrtime.bigint() - tReq) / 1e6;
    const upstreamMs = upstreamTime;
    dctx.latency = {
      decideMs: +decideMs.toFixed(2),
      totalMs: +totalMs.toFixed(2),
      upstreamMs,
      upstreamTtfbMs: result.ttfbMs ?? null,
      gwMs: upstreamMs == null ? null : +Math.max(0, totalMs - upstreamMs).toFixed(2),
    };
  }
  dctx.chosen = entry.key;
  if (!result.ok) dctx.error = result.error ?? null;
  addDecision(dctx);
  attachLatencyToRecent(dctx);
  // 上游失败（且没走到流式写出）时这里必须有回应，否则客户端永远等不到头（实测 40s+ 挂起）。
  if (result.clientCancel) return;   /* 客户端已经走了，别再往一个断掉的 socket 上写 */
  if (!result.ok && !res.headersSent) {
    if (result.status === 429) res.setHeader("retry-after",String(Math.max(1,Math.ceil((Date.parse(result.retryAt)-Date.now())/1000)||60)));
    return json(res, result.status || 502, { error: { code: "upstream_error", message: String(result.error ?? "上游返回错误").slice(0, 300) } });
  }
}

const providers = fixtureMode ? (await import("../../../tests/fixture-upstream.mjs")).fixture() :
  directProviders({data:DATA,port:()=>ACTUAL_PORT,changed:()=>{cache.at=0}});
const server = createServer(async (req, res) => {
  if (!remoteGuard(req, res)) return json(res, 401, { error: { code: "remote_unauthorized", message: "remote access requires Bearer token" } });

  let url;
  try { url = new URL(req.url, "http://localhost"); }
  catch { return json(res, 400, { error: "invalid URL" }); }
  const p = url.pathname;
  try {
    if (p === "/api/providers") {
      if (req.method !== "POST") return json(res,405,{error:"仅支持 POST"});
      if (fixtureMode || !isLoopback(req) || !localAction(req,ACTUAL_PORT))
        return json(res,403,{error:"请从本机 Switchboard 面板操作。"});
      if (!guardAdmin(req,res)) return;
      const action = JSON.parse(await readBody(req, 65536));
      try {
        return json(res,200,await providers.manage(action));
      } catch (e) {
        return json(res,e.status ?? 502,{error:e.status ? e.message : "平台操作异常，请刷新核对。"});
      } finally { cache.at = 0; }
    }
    if (p === "/api/client-routes") {
      if (!guardAdmin(req, res)) return;
      const available = freeLock && strictRates;
      if (req.method === "GET") {
        const state = managedClients.snapshot();
        if (process.platform === "win32" && isLoopback(req)) {
          const file = join(SOURCE, "scripts", "connect.ps1").replaceAll("'", "''");
          for (const c of state.clients) c.command = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File '" + file + "' -Client " + c.id;
        }
        return json(res, 200, { ...state, available });
      }
      if (req.method !== "POST") return json(res, 405, { error: "方法不支持" });
      if (!available || !isLoopback(req) || req.headers["x-switchboard-action"] !== "route" ||
          (req.headers.origin && !["http://127.0.0.1:" + ACTUAL_PORT, "http://localhost:" + ACTUAL_PORT].includes(req.headers.origin)))
        return json(res, 403, { error: "请从本机仅免费控制台切换" });
      const body = JSON.parse(await readBody(req));
      const cat = await buildCatalogTracked(true);
      const result = managedClients.change(body, key => cat.source.online && cat.entries.some(e =>
        e.key === key && e.freeSignal === "explicit-zero" && !hardFilter(e, {})));
      return json(res, result.status, { ...result, available });
    }
    const target = /^\/clients\/([a-z]+)(\/v1\/[^?]+)$/.exec(p);
    if (target) {
      const managed = managedClients.get(target[1]);
      if (!managed) return json(res, 404, { error: { message: "未知客户端入口" } });
      if (target[2] === "/v1/models" && req.method === "GET") {
        const rows = ["auto-free","auto"].map(id => ({ id, object:"model", owned_by:"switchboard", virtual:true, managed:true }));
        if (req.headers["anthropic-version"] || (req.headers["x-api-key"] && !req.headers.authorization)) return json(res,200,{data:rows.map(({id})=>({id,type:"model",display_name:id,created_at:new Date().toISOString()})),has_more:false,first_id:"auto-free",last_id:"auto"});
        return json(res,200,{object:"list",data:rows});
      }
      if (req.method === "POST") {
        if (target[2] === "/v1/responses") return await handleCompletion(req,res,false,true,managed);
        if (target[2] === "/v1/messages") return await handleCompletion(req,res,true,false,managed);
        if (target[2] === "/v1/chat/completions") return await handleCompletion(req,res,false,false,managed);
      }
    }
    if (p === "/api/health" && url.searchParams.has("local")) {
      // 托盘只核验进程归属，上游离线或响应缓慢时也能正确停止和重启本实例。
      return json(res, 200, { ok: true, service: "switchboard", instance, port: ACTUAL_PORT, pid: process.pid });
    }
    if (p === "/api/health") {
      const cat = await buildCatalogTracked().catch(() => null);
      const upOk = cat?.source.online;
      const ready = cat?.entries.filter(e => !blocked(e) && !hardFilter(e, {})).length ?? 0;
      return json(res, 200, { ok: true, uptime: process.uptime(), policy: settings.policy, cmdCache: null, mode: fixtureMode?"test":"standalone", upstream: upOk ? "up" : "down", freeLock, ready, verifiedFree: cat?.source.verifiedFree, catalogAgeMs: cat ? Date.now() - new Date(cat.generatedAt).getTime() : null, generatedAt: cat?.generatedAt ?? null, port: ACTUAL_PORT, host: HOST, pid: process.pid, service: "switchboard", instance });
    }
    if (p === "/api/remote/health") return json(res, 200, { ok: true, remote: !!settings.remote?.enabled });
    if (p === "/api/remote") {
      const hasToken = !!remoteToken();
      return json(res, 200, { enabled: !!settings.remote?.enabled, hasToken, tokenEnv: REMOTE_TOKEN_ENV, note: "公网 TLS 由外部反向代理提供；网关只做 Bearer 鉴权" });
    }
    if (p === "/api/catalog") return json(res, 200, await buildCatalogTracked(url.searchParams.has("refresh")));
    if (p === "/api/accounts") return json(res, 200, (await buildCatalogTracked()).accounts);
    if (p === "/api/ledger") {
      const catx = await buildCatalogTracked();
      const up = await providers.usage();
      const cl = up.credit ?? {}; const nm = cl.name_map ?? {};
      const rows = (catx.accounts ?? []).map((a) => {
        const es = (cl.entries ?? []).filter((x) => x.uid === a.uid);
        const last = es[es.length - 1] ?? null;
        const spent = es.filter((x) => x.kind === "spend").reduce((s, x) => s + Math.abs(x.amount || 0), 0);
        const expired = es.filter((x) => x.kind === "expire").reduce((s, x) => s + Math.abs(x.amount || 0), 0);
        return { id: a.id, provider: a.provider, uid: a.uid, label: nm[a.uid] || a.label, known: a.known, credits: a.known ? a.credits : null, lastBalance: last?.balance ?? null, lastNote: last?.note ?? null, lastAt: last?.ts ?? null, spent, expired, routable: a.routable, cooling: a.cooling, coolUntil: a.coolUntil, entries: es.slice(-6) };
      });
      return json(res, 200, rows);
    }
    if (p === "/api/quotas" && req.method === "POST") {
      if (!guardAdmin(req, res)) return;
      let b; try { b = JSON.parse((await readBody(req)) || "{}"); } catch { return json(res, 400, { error: "body 不是合法 JSON" }); }
      const id = String(b.id ?? "");
      if (!/^[a-z0-9][a-z0-9:_-]{0,80}$/i.test(id)) return json(res, 400, { error: "id 不合法" });
      if (!Object.keys(quotaOverrides).includes(id) && !(await buildCatalogTracked()).accounts?.some((a) => a.id === id)) return json(res, 404, { error: "账号不存在" });
      let patch;
      try { patch = cleanQuotaPatch(b); } catch (e) { return json(res, 400, { error: e.message }); }
      if (!Object.keys(patch).length) return json(res, 400, { error: "没有可登记字段（remaining/resetAt/expiresAt/note）" });
      quotaOverrides[id] = { ...(quotaOverrides[id] ?? {}), ...patch, updatedAt: new Date().toISOString() };
      try { await saveQuotaOverrides(); } catch { return json(res, 500, { error: "写入失败" }); }
      return json(res, 200, { ok: true, id, override: quotaOverrides[id] });
    }
    if (p === "/api/quotas" && req.method === "DELETE") {
      if (!guardAdmin(req, res)) return;
      const id = url.searchParams.get("id") ?? String(JSON.parse((await readBody(req)) || "{}").id ?? "");
      if (!id || !quotaOverrides[id]) return json(res, 404, { error: "没有该人工登记" });
      delete quotaOverrides[id];
      try { await saveQuotaOverrides(); } catch { return json(res, 500, { error: "写入失败" }); }
      return json(res, 200, { ok: true, removed: id });
    }
    if (p === "/api/quotas") {
      /* 统一额度结构：上游 /api/state 只给 credits/cooling，/api/usage 给 earn/spend/expire 流水；
         重置时间与到期时间上游没有字段，明确标 null + resetFieldsAvailable:false，不臆造。 */
      const catx = await buildCatalogTracked();
      const up = await providers.usage();
      const cl = up.credit ?? {};
      const nm = cl.name_map ?? {};
      const allEntries = cl.entries ?? [];
      const now = Date.now();
      const WEEK = 7 * 864e5;
      const overrideEnabled = Object.keys(quotaOverrides).length > 0;
      const rows = (catx.accounts ?? []).map((a) => {
        const es = allEntries.filter((x) => x.uid === a.uid);
        const spend7 = es.filter((x) => x.kind === "spend" && now - Date.parse(x.ts ?? "") <= WEEK).reduce((s, x) => s + Math.abs(x.amount || 0), 0);
        const burnPerDay = spend7 > 0 ? +(spend7 / 7).toFixed(2) : null;
        const last = es[es.length - 1] ?? null;
        const lastExpire = es.slice().reverse().find((x) => x.kind === "expire") ?? null;
        const ov = quotaOverrides[a.id] ?? {};
        const upstreamRemaining = a.known ? (a.credits ?? 0) : null;
        const remaining = ov.remaining != null ? ov.remaining : upstreamRemaining;
        const etaDays = remaining != null && burnPerDay && burnPerDay > 0 ? +(remaining / burnPerDay).toFixed(1) : null;
        const manualAt = ov.resetAt || ov.expiresAt || ov.note || ov.remaining != null;
        return {
          id: a.id, provider: a.provider, uid: a.uid, label: nm[a.uid] || a.label,
          tier: a.tier, unit: "credits",
          remaining, unknown: !a.known && ov.remaining == null, exhausted: remaining != null && remaining <= 0,
          burnPerDay, etaDays,
          resetAt: ov.resetAt || null, expiresAt: ov.expiresAt || a.expiresAt || null,
          manualNote: ov.note || null,
          remainingSource: ov.remaining != null ? "manual" : a.known ? "upstream" : "unknown",
          cooling: a.cooling, coolUntil: a.coolUntil,
          lastChangeAt: last?.ts ?? null, lastNote: last?.note ?? null, lastExpireAt: lastExpire?.ts ? isoOf(lastExpire.ts) : null,
          expiresSeen: !!lastExpire,
          dataSource: manualAt ? "manual+upstream:/api/state+ /api/usage" : "upstream:/api/state+ /api/usage",
          resetFieldsAvailable: !!ov.resetAt || !!ov.expiresAt,
          updatedAt: catx.generatedAt,
          routable: a.routable, dead: a.dead, disabled: a.disabled,
        };
      });
      const peakByProvider = new Map();
      for (const r of rows) { const cur = peakByProvider.get(r.provider) ?? 0; if (r.remaining != null && r.remaining > cur) peakByProvider.set(r.provider, r.remaining); }
      for (const r of rows) r.peak = peakByProvider.get(r.provider) ?? null;
      /* 提醒（对应 §7 的「免费资源耗尽提醒 / 额度即将重置提醒 / 额度即将过期提醒」）：
         只用真实可得的数据算：上游 remaining/burn、人工登记的 resetAt/expiresAt、冷却状态。
         拿不到的（例如上游重置时间）不猜，一律走 unknown 提示要求人工登记。 */
      const alerts = [];
      const push = (a) => alerts.push(a);
      const hLeft = (iso) => (iso ? (Date.parse(iso) - Date.now()) / 3600_000 : null);
      for (const r of rows) {
        const who = r.label || r.provider;
        if (r.exhausted) push({ severity: "critical", kind: "exhausted", id: r.id, title: `${who} 额度已耗尽`, detail: `remaining=${r.remaining ?? 0}` });
        else if (r.remaining != null && r.peak != null && r.peak > 0 && r.remaining <= r.peak * 0.1) push({ severity: "warning", kind: "low", id: r.id, title: `${who} 余额低于峰值 10%`, detail: `remaining=${r.remaining} / peak=${r.peak}` });
        if (r.etaDays != null && r.etaDays <= 1) push({ severity: "warning", kind: "soon_exhaust", id: r.id, title: `${who} 预计 ${r.etaDays.toFixed(1)} 天内耗尽`, detail: `burnPerDay=${r.burnPerDay}` });
        const rh = hLeft(r.resetAt);
        if (rh != null && rh >= 0 && rh <= 24) push({ severity: "info", kind: "reset_soon", id: r.id, title: `${who} 额度 ${Math.round(rh)} 小时后重置`, detail: `resetAt=${r.resetAt}` });
        const eh = hLeft(r.expiresAt);
        if (eh != null && eh >= 0 && eh <= 48) push({ severity: "warning", kind: "expire_soon", id: r.id, title: `${who} 额度 ${Math.round(eh)} 小时后到期`, detail: `expiresAt=${r.expiresAt}` });
        if (r.cooling && r.coolUntil) { const ch = hLeft(r.coolUntil); if (ch != null && ch >= 0) push({ severity: "info", kind: "cooling", id: r.id, title: `${who} 冷却中（约 ${Math.round(ch)} 小时）`, detail: `coolUntil=${r.coolUntil}` }); }
      }
      const unknownRows = rows.filter((r) => r.unknown);
      if (unknownRows.length) push({ severity: "info", kind: "unknown", id: null, title: `${unknownRows.length} 个账号额度未知`, detail: "上游不提供余额，需在账号详情人工登记" });
      const budget = budgetLine();
      if (Number(budget.requestsPerDay ?? 0) > 0) {
        const left = Number(budget.requestsPerDay) - budget.usedToday;
        if (left <= 0) push({ severity: "critical", kind: "budget_exhausted", id: null, title: "今日请求预算已用尽", detail: `usedToday=${budget.usedToday} / ${budget.requestsPerDay}` });
        else if (left <= Math.max(1, Number(budget.requestsPerDay) * 0.1)) push({ severity: "warning", kind: "budget_low", id: null, title: `今日预算仅剩 ${left} 次请求`, detail: `usedToday=${budget.usedToday} / ${budget.requestsPerDay}` });
      }
      // token 预算：按「已记账 + 进行中预留」计算，避免并发时看着还有余量其实已经压线
      const spent = Number(budget.tokensDay ?? 0) + Number(budget.pending ?? 0);
      if (Number(budget.tokensPerDay ?? 0) > 0) {
        const pct = spent / Number(budget.tokensPerDay);
        if (pct >= 1) push({ severity: "critical", kind: "tokens_exhausted", id: null, title: "今日 token 预算已用尽", detail: `tokensDay=${spent}（含预留）/ ${budget.tokensPerDay}` });
        else if (pct >= 0.8) push({ severity: "warning", kind: "tokens_low", id: null, title: `今日 token 预算已用 ${(pct * 100).toFixed(0)}%`, detail: `tokensDay=${spent}（含预留）/ ${budget.tokensPerDay}` });
      }
      const alertCounts = { critical: alerts.filter((a) => a.severity === "critical").length, warning: alerts.filter((a) => a.severity === "warning").length, info: alerts.filter((a) => a.severity === "info").length };
      const knownRows = rows.filter((r) => !r.unknown);
      const summary = {
        rows: rows.length, known: knownRows.length, unknown: rows.length - knownRows.length,
        free: rows.filter((r) => r.tier === "free").length,
        totalRemaining: +knownRows.reduce((s, r) => s + (r.remaining ?? 0), 0).toFixed(1),
        exhausted: knownRows.filter((r) => r.exhausted).map((r) => r.provider + ":" + r.uid),
        soonExhaust: knownRows.filter((r) => r.etaDays != null && r.etaDays <= 3).map((r) => r.provider + ":" + r.uid),
        cooling: rows.filter((r) => r.cooling).length,
        expireCount: knownRows.filter((r) => r.expiresSeen).length,
        budget: budgetLine(),
      };
      return json(res, 200, {
        ok: true, generatedAt: catx.generatedAt, catalogAgeMs: catx ? now - Date.parse(catx.generatedAt) : null,
        note: "上游无 resetAt/expiresAt 字段；默认 UNKNOWN。标记「人工」的字段来自本机 quota-overrides.json（Owner 录入），不影响上游。",
        alerts, alertCounts, resetFieldsAvailable: overrideEnabled, manualOverrides: Object.keys(quotaOverrides), summary, rows,
      });
    }
    if (p === "/api/status") {
      const catx = lastCatalog;
      const rows = (catx?.accounts ?? []).map((a) => ({ id: a.id, provider: a.provider, routable: a.routable, cooling: a.cooling, credits: a.known ? a.credits : null, unknown: !a.known }));
      return json(res, 200, { ok: true, uptime: process.uptime(), policy: settings.policy, generatedAt: catx?.generatedAt ?? null, catalogAgeMs: catx ? Date.now() - Date.parse(catx.generatedAt) : null, totals: catx?.totals ?? null, budget: budgetLine(), accounts: rows, decisions: decisions.length, recent: recent.slice(0, 3).map((r) => ({ at: r.at, key: r.key, ok: r.ok, ms: r.ms, stream: r.stream })) });
    }
    if (p === "/api/admin-token") { if (req.socket.remoteAddress?.replace("::ffff:", "") !== "127.0.0.1" && req.socket.remoteAddress !== "::1") return json(res, 403, { error: "loopback only" }); return json(res, 200, { token: ADMIN_TOKEN }); }
    if (p === "/api/recent") return json(res, 200, recent);
    // 性能口径：只统计「网关自己」的时间（gwMs）与决策时间（decideMs），供应商延迟单独列，绝不混算。
    if (p === "/api/latency") {
      const n = Math.min(300, Number(url.searchParams.get("n") ?? 100));
      const rows = decisions.filter((d) => d.kind === "request" && d.latency).slice(0, n);
      const pick = (f) => rows.map((d) => f(d.latency)).filter((x) => typeof x === "number");
      const gw = pick((l) => l.gwMs), dc = pick((l) => l.decideMs), ttf = pick((l) => l.upstreamTtfbMs), tot = pick((l) => l.totalMs), up = pick((l) => l.upstreamMs);
      return json(res, 200, {
        ok: true, samples: rows.length, window: `${rows.length} 条最近真实请求`,
        gatewayOwn: { p50: pct(gw, 0.5), p95: pct(gw, 0.95), max: gw.length ? Math.max(...gw) : null },
        decide: { p50: pct(dc, 0.5), p95: pct(dc, 0.95) },
        upstreamTtfb: { p50: pct(ttf, 0.5), p95: pct(ttf, 0.95) },
        upstreamTotal: { p50: pct(up, 0.5), p95: pct(up, 0.95) },
        clientTotal: { p50: pct(tot, 0.5), p95: pct(tot, 0.95) },
        note: "gwMs = 客户端总耗时 - 上游耗时；供应商排队/生成本身不计入网关附加延迟",
      });
    }
    if (p === "/api/decisions") {
      if (!guardAdmin(req, res)) return;
      const limit = Math.min(200, Number(url.searchParams.get("limit") ?? 50));
      return json(res, 200, decisions.slice(0, limit));
    }
    if (p.startsWith("/api/decisions/") && req.method === "GET") {
      if (!guardAdmin(req, res)) return;
      const id = p.slice("/api/decisions/".length);
      const d = decisions.find((x) => x.id === id);
      return d ? json(res, 200, d) : json(res, 404, { error: "not found" });
    }
    if (p === "/api/weights") {
      if (!guardAdmin(req, res)) return;
      if (req.method === "POST") {
        const body = JSON.parse((await readBody(req)) || "{}");
        const policy = String(body.policy ?? "");
        if (!PROFILES[policy]) return json(res, 400, { error: "unknown policy" });
        const w = body.weights ?? {};
        const ok = ["q", "v", "r", "s"].every((k) => w[k] == null || (typeof w[k] === "number" && w[k] >= 0 && w[k] <= 100));
        if (!ok) return json(res, 400, { error: "权重必须是 0..100 的数字（q/v/r/s）" });
        const nums = Object.fromEntries(Object.entries(w).filter(([, v]) => typeof v === "number"));
        const base = Object.fromEntries(Object.entries(settings.weights?.[policy] ?? {}).filter(([k]) => !(k in w)));
        const merged = { ...base, ...nums };
        if (!Object.keys(merged).length) delete settings.weights?.[policy];
        else settings.weights = { ...(settings.weights ?? {}), [policy]: merged };
        await saveSettings(); cache.at = 0;
        return json(res, 200, { ok: true, policy, weights: weightsFor(policy) });
      }
      const all = Object.fromEntries(Object.keys(PROFILES).map((k) => [k, weightsFor(k)]));
      return json(res, 200, { weights: all, overrides: settings.weights ?? {} });
    }
    if (p === "/api/policy" && req.method === "POST") {
      if (!guardAdmin(req, res)) return;
      const { policy } = JSON.parse((await readBody(req)) || "{}");
      if (!PROFILES[policy]) return json(res, 400, { error: "unknown policy" });
      settings.policy = policy; await saveSettings(); cache.at = 0;
      return json(res, 200, { ok: true, policy });
    }
    if (p === "/api/policy") {
      if (!guardAdmin(req, res)) return;
      const want = url.searchParams.get("policy") ?? null;
      if (want) {
        if (!PROFILES[want]) return json(res, 400, { error: "unknown policy", policy: settings.policy });
        settings.policy = want; await saveSettings(); cache.at = 0;
      }
      return json(res, 200, { policy: settings.policy, profiles: PROFILES });
    }
    /* 配置导出 / 导入：只含策略、预算、超时与权重；绝不含密钥、账号或日志 */
    if (p === "/api/config/export") {
      if (!guardAdmin(req, res)) return;
      const payload = { version: 1, exportedAt: new Date().toISOString(), policy: settings.policy, budget: settings.budget ?? {}, timeouts: settings.timeouts ?? {}, weights: settings.weights ?? {}, remoteEnabled: !!settings.remote?.enabled };
      return json(res, 200, payload);
    }
    if (p === "/api/config/import" && req.method === "POST") {
      if (!guardAdmin(req, res)) return;
      let body; try { body = JSON.parse((await readBody(req)) || "{}"); } catch { return json(res, 400, { error: "body 不是合法 JSON" }); }
      if (!body || typeof body !== "object") return json(res, 400, { error: "需要对象" });
      const applied = [];
      if (body.policy && PROFILES[body.policy]) { settings.policy = body.policy; applied.push("policy"); }
      if (body.budget && typeof body.budget === "object") { for (const k of applyBudgetLimits(body.budget)) applied.push("budget." + k); }
      if (body.timeouts && typeof body.timeouts === "object") { settings.timeouts = { ...settings.timeouts, ...pickNum(body.timeouts, ["firstByteMs", "totalMs", "nonStreamMs"]) }; applied.push("timeouts"); }
      if (body.weights && typeof body.weights === "object") {
        const w = {};
        for (const [pol, vals] of Object.entries(body.weights)) {
          if (!PROFILES[pol]) continue;
          const clean = pickNum(vals ?? {}, ["q", "v", "r", "s"]);
          if (Object.keys(clean).length) w[pol] = clean;
        }
        if (Object.keys(w).length) settings.weights = w;
        applied.push("weights");
      }
      if (typeof body.remoteEnabled === "boolean") { settings.remote = { ...(settings.remote ?? {}), enabled: body.remoteEnabled }; applied.push("remoteEnabled"); }
      await saveSettings(); cache.at = 0;
      return json(res, 200, { ok: true, applied });
    }
    if (p === "/api/usage" && req.method === "GET") return json(res, 200, budgetLedger.snapshot());
    if (p === "/api/budget" && req.method === "GET") {
      const snap = budgetLedger.snapshot();
      const lim = settings.budget ?? {};
      return json(res, 200, {
        ok: true,
        budget: {
          ...lim, paidAllow: paidEnabled(), freeLock,
          usedToday: snap.reqDay,
          tokensDay: snap.tokensDay,
          tokensMonth: snap.tokensMonth,
          pending: snap.pending,
          byClient: snap.byClient,
          byModel: snap.byModel,
          day: snap.day,
          month: snap.month,
        },
        usage: snap,
        note: "usage 是账本原始快照；budget 是限制与用量的合并视图（pending = 进行中请求的预留）",
      });
    }
    if (p === "/api/budget" && req.method === "POST") {
      if (!guardAdmin(req, res)) return;
      const body = JSON.parse((await readBody(req)) || "{}");
      if (body.resetToday === true) {
        const previous = budgetLedger.snapshot();
        await budgetLedger.resetToday();
        return json(res, 200, { ok: true, resetToday: true, previous, current: budgetLedger.snapshot() });
      }
      // 白名单校验：只收有限的非负数与 {key: 数字} 映射，别让一个 POST 把 settings.budget 变成任意结构
      const applied = applyBudgetLimits(body);
      await saveSettings();
      return json(res, 200, { ok: true, applied, budget: budgetLine(), usage: budgetLedger.snapshot() });
    }
    if (p === "/api/timeouts" && req.method === "POST") {
      if (!guardAdmin(req, res)) return;
      const body = JSON.parse((await readBody(req)) || "{}");
      settings.timeouts = { ...settings.timeouts, ...body };
      await saveSettings();
      return json(res, 200, { ok: true, timeouts: { ...settings.timeouts } });
    }
    if (p === "/api/probe" && req.method === "POST") {
      if (!guardAdmin(req, res)) return;
      const body = JSON.parse((await readBody(req)) || "{}");
      const { model = "auto", force = false } = body;
      if (!force) {
        const gate = probeAllowed();
        if (!gate.ok) return json(res, 429, { error: { code: "probe_throttled", message: gate.reason } });
      }
      const cat = await buildCatalogTracked();
      const key = Object.hasOwn(VIRTUAL, model)
        ? decide(cat, { virtual: model, policy: model === "auto" ? settings.policy : VIRTUAL[model], req: { vision: model === "auto-vision" } }).chosen
        : model;
      const entry = cat.entries.find((e) => e.key === key || e.id === key);
      if (!entry) return json(res, 404, { error: "unknown model " + model });
      if (blocked(entry)) return json(res, 403, { error: { code: "price_not_verified", message: "仅允许已核价的免费模型" } });
      return json(res, 200, await probeEntry(entry, { force }));
    }
    if (p === "/api/probe-all" && req.method === "POST") {
      if (!guardAdmin(req, res)) return;
      const body = JSON.parse((await readBody(req)) || "{}");
      const gate = probeAllowed();
      if (!gate.ok) return json(res, 429, { error: { code: "probe_throttled", message: gate.reason }, lastAllAt: probeState.lastAllAt ? new Date(probeState.lastAllAt).toISOString() : null });
      const cat = await buildCatalogTracked();
      const limit = Math.min(8, Math.max(1, Number(body.limit ?? 8)));
      const targets = cat.entries.filter(e => !blocked(e) && !hardFilter(e, {})).slice(0, limit);
      const out = [];
      for (const e of targets) out.push(await probeEntry(e));
      probeState.lastAllAt = Date.now(); probeState.runs += 1;
      return json(res, 200, { probed: out.length, freshCount: out.filter((x) => x.fresh).length, reusedCount: out.filter((x) => !x.fresh).length, runAt: new Date(probeState.lastAllAt).toISOString(), runs: probeState.runs, results: out });
    }
    if (p === "/api/decisions/clear" && req.method === "POST") {
      if (!guardAdmin(req, res)) return;
      decisions = []; cache.at = 0; saveDecisionsSoon();
      return json(res, 200, { ok: true, cleared: true });
    }
    if (p.startsWith("/api/orchestrate")) return json(res,403,{error:"此网关仅处理模型请求"});
    if (p === "/api/route" && req.method === "POST") {
      const { model = "auto" } = JSON.parse((await readBody(req)) || "{}");
      const cat = await buildCatalogTracked();
      if (Object.hasOwn(VIRTUAL, model)) return json(res, 200, decide(cat, { virtual: model, policy: model === "auto" ? settings.policy : VIRTUAL[model], req: { vision: model === "auto-vision" } }));
      const e = cat.entries.find((x) => x.key === model || x.id === model);
      if (e && blocked(e)) return json(res, 200, { chosen: null, reason: "模型未通过免费核验", candidates: [] });
      return json(res, 200, { chosen: e?.key ?? null, reason: e ? "手工指定" : "未知模型", candidates: e ? [{ key: e.key, score: e.score }] : [] });
    }
    if (p === "/v1/models") {
      const cat = await buildCatalogTracked();
      const explicit = cat.entries.filter(e => !e.placeholder && !blocked(e)).map((e) => ({ id: e.key, object: "model", owned_by: e.provider, tier: e.tier, health: e.health.state, routable: e.routable }));
      const virtual = VIRTUAL_LIST.map((m) => ({ id: m.id, object: "model", owned_by: "switchboard", policy: m.policy, virtual: true }));
      const claudeIds = ["claude-opus-5-5", "claude-opus-4-8", "claude-opus-4-7", "claude-opus-4-6", "claude-opus-4-5", "claude-sonnet-5", "claude-sonnet-4-6", "claude-sonnet-4-5", "claude-haiku-5-5", "claude-haiku-4-5", "claude-fable"].map((id) => ({ id, object: "model", owned_by: "switchboard-alias", alias: true }));
      const all = [...virtual, ...explicit, ...claudeIds];
      // Anthropic 客户端（x-api-key / anthropic-version）期望 Anthropic 形态
      const anthropic = Boolean(req.headers["anthropic-version"] || (req.headers["x-api-key"] && !req.headers.authorization));
      if (anthropic) {
        return json(res, 200, {
          data: all.map((m) => ({ id: m.id, type: "model", display_name: m.id, created_at: new Date().toISOString() })),
          has_more: false, first_id: all[0]?.id ?? null, last_id: all[all.length - 1]?.id ?? null,
        });
      }
      return json(res, 200, { object: "list", data: all });
    }
    if (p === "/v1/responses" && req.method === "POST") return await handleCompletion(req, res, false, true);
    if (p === "/v1/chat/completions" && req.method === "POST") return await handleCompletion(req, res, false);
    if (p === "/v1/messages" && req.method === "POST") return await handleCompletion(req, res, true);
    if ((p === "/v1/messages/count_tokens" || target?.[2] === "/v1/messages/count_tokens") && req.method === "POST") { let b; try { b = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: { type: "invalid_request_error", message: "body 不是合法 JSON" } }); } return json(res, 200, { input_tokens: Math.max(1, Math.ceil(JSON.stringify(b.messages ?? b).length / 3.5)) }); }

    if (p === "/tokens.css") return serveStatic(res, join(SOURCE, "packages", "ui", "src", "tokens.css"));
    if (p === "/" || p === "/index.html") return serveStatic(res, join(PUBLIC, "index.html"));
    if (p === "/app.css") return serveStatic(res, join(PUBLIC, "app.css"));
    if (p === "/app.js" || p === "/clients.js" || p === "/providers.js") return serveStatic(res, join(PUBLIC, p.slice(1)));
    return json(res, 404, { error: "not found", path: p });
  } catch (e) {
    if (res.headersSent || res.destroyed) return res.end();
    if (e instanceof SyntaxError) return json(res, 400, { error: { code: "invalid_json", message: "无效的 JSON 请求" } });
    return json(res, e.status ?? 500, { error: { code: "internal", message: String(e?.message ?? e) } });
  }
});

// 远程访问：settings.remote.enabled 时，非回环来源必须带 Bearer token
const REMOTE_TOKEN_ENV = "SWITCHBOARD_REMOTE_KEY";
const remoteToken = () => process.env[REMOTE_TOKEN_ENV] || "";
function remoteGuard(req, res) {
  if (!settings.remote?.enabled) return true;
  const ip = String(req.socket?.remoteAddress || "");
  if (ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1") return true;
  const tok = remoteToken();
  // 开启远程但未配 token：拒绝对所有非回环来源，避免无鉴权暴露（fail-closed）
  if (!tok) return false;
  const h = String(req.headers["authorization"] || "");
  return h === "Bearer " + tok;
}

/* 运行时事实：真正监听的端口与 pid 落一份 runtime.json（托盘、一键启动、自检脚本都读它，
   不再各自假设「一定是 7861」）。 */
let ACTUAL_PORT = PORT;
async function writeRuntime(port) {
  await atomicJSON(join(DATA, "runtime.json"), { service: "switchboard", instance, host: HOST, port, pid: process.pid,
    startedAt: new Date().toISOString(), explicitPort: PORT_EXPLICIT, upstream: fixtureMode ? "test" : "direct" });
}
function tryListen(port) {
  return new Promise((resolve) => {
    const onceErr = (e) => { server.removeListener("listening", onceOk); resolve(e.code === "EADDRINUSE" ? null : Promise.reject(e)); };
    const onceOk = () => { server.removeListener("error", onceErr); resolve({ port: server.address().port }); };
    server.once("error", onceErr);
    server.once("listening", onceOk);
    server.listen(port, HOST);
  });
}
async function listenWithFallback(startPort) {
  /* 语义（2026-12-12）：显式指定也算「优先选择」，被占时照样顺延——但一定在 stderr 说清楚；
     连续 11 个端口全被占才放弃（exit 2，并在提示里告诉用户显式指定端口）。
     「撞端口就整机不可用」比「悄悄换了个端口」更难受。 */
  let p = startPort;
  for (let i = 0; i < 11; i++) {
    const r = p === providers.port ? null : await tryListen(p);
    if (r && typeof r === "object") return r.port;
    if (i === 10) return null;
    console.error(`[switchboard] ${p} 被占用（不是本服务）${PORT_EXPLICIT ? "，你指定的端口被占" : ""}，顺延到 ${p + 1}`);
    p += 1;
  }
  return null;
}
async function bootstrap() {
  const actual = await listenWithFallback(PORT);
  if (actual == null) {
    console.error(`[switchboard] 从 ${HOST}:${PORT} 起连续 11 个端口（${PORT}..${PORT + 10}）都被占用，无法自动顺延${PORT_EXPLICIT ? `（含你指定的 ${PORT}）` : ""}；请显式指定一个空闲的 SWITCHBOARD_PORT。`);
    process.exit(2);
  }
  ACTUAL_PORT = actual;
  await writeRuntime(actual);
  providers.start?.();
  console.log(`switchboard v0.3 → http://${HOST}:${actual}/  (provider ${fixtureMode?"test":"direct"}, policy ${settings.policy}${actual !== PORT ? `，默认端口 ${PORT} 被占用已顺延` : ""})`);
}
bootstrap().catch(error => { console.error("[switchboard] 启动失败", error.message); process.exit(1); });


























































