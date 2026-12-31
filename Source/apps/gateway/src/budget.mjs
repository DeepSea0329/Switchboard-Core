/**
 * budget.mjs — 预算账本与「先预留、后结算」契约（本机零依赖，单进程事件循环内串行）。
 *
 * 为什么不用「请求完了再记账」：并发请求在计数回写前都能通过检查，20 个并发能一起越过上限。
 * SiftGate（`src/budget/budget.service.ts`，2026-12-11 抓取，MIT）给出的做法是
 * `reserve(estimatedTokens, estimatedCostUsd)` 先占位、返回 `commit(actual)/release()`；
 * 它在 PostgreSQL 下靠事务 + 行锁保证，我们单进程没有多写者，事件循环内同步增减即等价，
 * 反而少了 DB 依赖与锁等待（见 Reports/OPEN_SOURCE_DECISIONS.md 附录 D）。
 *
 * 作用域（对应 Objective §7「单日预算/单月预算/单客户端预算/单模型预算」）：
 *   requestsPerDay   —— 日请求数（等价于原来的 budget.requestsPerDay）
 *   tokensPerDay     —— 日 token 数
 *   tokensPerMonth   —— 月 token 数
 *   tokensByClient   —— { "Claude Code": 20000, ... } 单客户端日均 token
 *   tokensByModel    —— { "qodercn/deepseek-flash": 50000, ... } 单模型日均 token
 * 预留量 = 提示词估算 + 请求内的 max_tokens（拿不到就按默认值），结算 = 上游真实 usage，拿不到就用估算值。
 */

import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const DEFAULT_OUTPUT_ESTIMATE = 1024; // 上游没给 max_tokens 时按 1k 输出预留

export function estimateTokens(chat) {
  // 4 字符 ≈ 1 token（与 main.mjs 里 count_tokens 的口径一致，估个量不追求精确）
  const promptChars = JSON.stringify({
    messages: chat?.messages ?? [],
    system: chat?.system ?? null,
    tools: chat?.tools ?? null,
  }).length;
  const prompt = Math.max(1, Math.ceil(promptChars / 3.5));
  const out = Number(chat?.max_tokens ?? chat?.max_completion_tokens ?? 0) > 0
    ? Number(chat.max_tokens ?? chat.max_completion_tokens)
    : DEFAULT_OUTPUT_ESTIMATE;
  return prompt + out;
}

const dayOf = (d = new Date()) => [d.getFullYear(), String(d.getMonth()+1).padStart(2,"0"), String(d.getDate()).padStart(2,"0")].join("-");
const monthOf = (d = new Date()) => dayOf(d).slice(0, 7);
const emptyDay = () => ({ reqDay: 0, tokensDay: 0, inputDay: 0, outputDay: 0, estimatedDay: 0, successDay: 0, byClient: {}, byModel: {} });

export function createBudgetLedger({ dataDir, getLimits }) {
  const file = join(dataDir, "budget-ledger.json");
  let ledger = {
    day: dayOf(), month: monthOf(),
    ...emptyDay(), tokensMonth: 0, updatedAt: null,
  };
  // 未结算的预留，只在内存里；进程重启即释放（不会把「进行中的请求」算成已用）
  const holds = { reqs: 0, tokens: 0, byClient: {}, byModel: {} };

  // 账本体积很小。每笔结算直接原子替换，托盘异常重启时不丢最后一笔。
  let persistenceError = null;
  function save() {
    ledger.updatedAt = new Date().toISOString();
    const tmp = file + "." + process.pid + ".tmp";
    try {
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(tmp, JSON.stringify(ledger), "utf8");
      renameSync(tmp, file);
      persistenceError = null;
    } catch (e) {
      persistenceError = e.code || "write_failed";
      console.error("[budget] 保存失败", persistenceError);
    }
  }

  function rollover() {
    const d = dayOf(), m = monthOf();
    let changed = false;
    if (ledger.month !== m) { ledger.month = m; ledger.tokensMonth = 0; changed = true; }
    if (ledger.day !== d) { Object.assign(ledger, emptyDay(), { day: d }); changed = true; }
    if (changed) save();
    return changed;
  }

  const num = (v) => (Number(v) > 0 ? Number(v) : 0);
  const get = (obj, k) => Object.hasOwn(obj, k) ? Number(obj[k]) || 0 : 0;

  function limitsOf() {
    const b = getLimits() ?? {};
    return {
      requestsPerDay: num(b.requestsPerDay),
      tokensPerDay: num(b.tokensPerDay),
      tokensPerMonth: num(b.tokensPerMonth),
      tokensByClient: b.tokensByClient && typeof b.tokensByClient === "object" ? b.tokensByClient : {},
      tokensByModel: b.tokensByModel && typeof b.tokensByModel === "object" ? b.tokensByModel : {},
    };
  }

  function exceeded(scope, limit, used, requested) {
    return { ok: false, scope, limit, used: +used.toFixed(0), requested, over: +(used + requested - limit).toFixed(0) };
  }

  /**
   * 预留。所有作用域一起检查：任意一个会超额就整体拒绝（不做部分占用），
   * 与 SiftGate 的 `evaluateRuleProjections` 一样「先投影、再统一 apply」。
   */
  function reserve({ client, model, estTokens }) {
    rollover();
    const L = limitsOf();
    const est = Math.max(1, Math.round(Number(estTokens) || 0));
    if (L.requestsPerDay && ledger.reqDay + holds.reqs + 1 > L.requestsPerDay)
      return exceeded("requests/day", L.requestsPerDay, ledger.reqDay + holds.reqs, 1);
    if (L.tokensPerDay && ledger.tokensDay + holds.tokens + est > L.tokensPerDay)
      return exceeded("tokens/day", L.tokensPerDay, ledger.tokensDay + holds.tokens, est);
    if (L.tokensPerMonth && ledger.tokensMonth + holds.tokens + est > L.tokensPerMonth)
      return exceeded("tokens/month", L.tokensPerMonth, ledger.tokensMonth + holds.tokens, est);
    const cLimit = num(L.tokensByClient[client]);
    if (cLimit && get(ledger.byClient, client) + get(holds.byClient, client) + est > cLimit)
      return exceeded(`tokens/client:${client}`, cLimit, get(ledger.byClient, client) + get(holds.byClient, client), est);
    const mLimit = num(L.tokensByModel[model]);
    if (mLimit && get(ledger.byModel, model) + get(holds.byModel, model) + est > mLimit)
      return exceeded(`tokens/model:${model}`, mLimit, get(ledger.byModel, model) + get(holds.byModel, model), est);

    holds.reqs += 1; holds.tokens += est;
    holds.byClient[client] = get(holds.byClient, client) + est;
    holds.byModel[model] = get(holds.byModel, model) + est;

    let settled = false;
    const unhold = () => {
      holds.reqs -= 1; holds.tokens -= est;
      holds.byClient[client] = Math.max(0, get(holds.byClient, client) - est);
      holds.byModel[model] = Math.max(0, get(holds.byModel, model) - est);
    };
    return {
      ok: true, est,
      /** 结算：actual 是上游真实 token；拿不到（流式没回 usage / 出错）就按估算值落账 */
      retarget(nextModel) {
        if (settled) throw Error("预留已结算");
        if (model === nextModel) return { ok: true };
        const limit = num(limitsOf().tokensByModel[nextModel]);
        const used = get(ledger.byModel, nextModel) + get(holds.byModel, nextModel);
        if (limit && used + est > limit) return exceeded("tokens/model:" + nextModel, limit, used, est);
        holds.byModel[model] = Math.max(0, get(holds.byModel, model) - est);
        holds.byModel[nextModel] = get(holds.byModel, nextModel) + est;
        model = nextModel;
        return { ok: true };
      },
      commit(actualTokens, usage) {
        if (settled) return; settled = true;
        unhold();
        rollover();
        const actual = Number(actualTokens) > 0 ? Number(actualTokens) : est;
        ledger.reqDay += 1;
        ledger.successDay++;
        ledger.inputDay += num(usage?.prompt_tokens);
        ledger.outputDay += num(usage?.completion_tokens);
        const estimated = !num(actualTokens) || usage?.estimated === true;
        if (estimated) ledger.estimatedDay += actual;
        ledger.tokensDay += actual;
        ledger.tokensMonth += actual;
        ledger.byClient[client] = get(ledger.byClient, client) + actual;
        ledger.byModel[model] = get(ledger.byModel, model) + actual;
        save();
        return { tokens: actual, estimated: estimated ? actual : null };
      },
      /** 失败/取消：请求数也算一次（上游确实被调用过），token 不记 */
      release({ countRequest = false } = {}) {
        if (settled) return; settled = true;
        unhold();
        if (countRequest) { rollover(); ledger.reqDay += 1; save(); }
      },
      get settled() { return settled; },
    };
  }

  function snapshot() {
    rollover();
    const L = limitsOf();
    return {
      day: ledger.day, month: ledger.month,
      reqDay: ledger.reqDay, tokensDay: ledger.tokensDay, tokensMonth: ledger.tokensMonth,
      inputDay: ledger.inputDay, outputDay: ledger.outputDay, estimatedDay: ledger.estimatedDay,
      successDay: ledger.successDay, persistenceError,
      byClient: { ...ledger.byClient }, byModel: { ...ledger.byModel },
      pending: { reqs: holds.reqs, tokens: holds.tokens },
      limits: L,
      updatedAt: ledger.updatedAt,
    };
  }

  async function load() {
    try { if (existsSync(file)) ledger = { ...ledger, ...JSON.parse(await readFile(file, "utf8")) }; } catch {}
    rollover();
    return snapshot();
  }

  async function resetToday() {
    const previous = { ...ledger };
    Object.assign(ledger, emptyDay(), { day: dayOf() });
    save();
    return previous;
  }

  return { reserve, snapshot, load, resetToday };
}
