import { readFileSync } from "node:fs";
import { join } from "node:path";

export function rootURL(value) {
  const u = new URL(value);
  if (!["http:", "https:"].includes(u.protocol) || u.username || u.password || u.search || u.hash)
    throw Error("Invalid WildWork base URL");
  return u.href.replace(/\/+$/, "").replace(/\/v1$/, "");
}

// 本机 WildWork 的价格表独立于模型目录。账号余额、赠送额度和历史用量均不能证明免费。
export function prices(home, rates) {
  try {
    const data = JSON.parse(readFileSync(join(home, "data", "pricing-cache.json"), "utf8"));
    const age = Date.now() - Date.parse(data.fetched);
    if (!(age >= -60000 && age < 86400000)) return new Set();
    const free = new Set(), seen = new Set();
    for (const row of data.models) {
      const key = row.channel + "/" + row.model;
      // Kilo 独立发布的 /free 入口也必须有自己的明确零费率。价格重复或含义不明时拒绝。
      if (!seen.has(key) && row.explicit === true && row.rate === 0 && (/[-:]free$/i.test(row.model) || key === "kilo/kilo-auto/free"))
        free.add(key);
      else free.delete(key);
      // Positive multipliers are informative even when WildWork omits 'explicit'.
      if (!seen.has(key) && Number.isFinite(row.rate) && (row.rate > 0 || (row.rate === 0 && row.explicit === true)))
        rates?.set(key,row.rate);
      else rates?.delete(key);
      seen.add(key);
    }
    return free;
  } catch { rates?.clear(); return new Set(); }
}

export function safeRoute(key, state, priceList) {
  if (!state || !Array.isArray(state.accounts) || state.backup_proxy || state.backup_proxy_active !== false ||
      !priceList.has(key) || !state.compat || !Array.isArray(state.model_fallback ?? [])) return false;
  // A newly added custom provider must not inherit a built-in provider's cached zero price.
  if (state.custom_channels != null && (!Array.isArray(state.custom_channels) ||
      state.custom_channels.some(c => c?.name === key.split("/")[0]))) return false;
  const aliases = [key, key.slice(key.indexOf("/") + 1), "*"];
  if (aliases.some(name => Object.hasOwn(state.compat.model_map ?? {}, name))) return false;
  // 由网关自己在逐个核过价的模型间切换，禁止上游替换成另一个模型。
  return !(state.model_fallback ?? []).some(rule => !rule?.from || aliases.includes(rule.from));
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
