import { existsSync, readFileSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// 每个客户端有独立的本机入口。客户端配置一次即可，网关只在请求开始时取一次当前选择。
const clients = [
  ["codex", "Codex", "Responses"],
  ["claude", "Claude Code", "Messages"],
  ["opencode", "OpenCode", "Chat Completions"],
  ["dsh", "DSH", "Chat Completions"],
].map(([id, name, protocol]) => ({ id, name, protocol, path: "/clients/" + id }));

const modes = ["auto-free", "auto", "auto-fast", "auto-quality", "auto-coding", "auto-reasoning", "auto-quota"];
const valid = v => typeof v === "string" && (modes.includes(v) || /^[^/\s]+\/\S+$/.test(v));

export function clientRoutes(data) {
  const directory = join(data, "clients");
  const file = join(directory, "routes.json");
  let records = {}, broken = false;
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8"));
      if (!parsed || parsed.schema !== 1 || !parsed.clients || Array.isArray(parsed.clients) || typeof parsed.clients !== "object") throw Error();
      for (const [key, row] of Object.entries(parsed.clients)) {
        if (!clients.some(c => c.id === key) || !valid(row.model) || !Number.isSafeInteger(row.revision) ||
            (row.previous != null && !valid(row.previous))) throw Error();
      }
      records = parsed.clients;
    } catch { broken = true; }
  }
  const get = id => {
    const base = clients.find(c => c.id === id);
    if (!base) return null;
    const row = records[id];
    return { ...base, model: row?.model || "auto-free", previous: row?.previous || null,
      revision: row?.revision ?? 0, updatedAt: row?.updatedAt ?? null, broken };
  };
  const snapshot = () => ({ clients: clients.map(c => get(c.id)), modes, broken });
  function change(body, isEligible) {
    const current = get(body?.id);
    if (!current) return { status: 400, error: "未知客户端" };
    if (broken) return { status: 503, error: "接入配置损坏，已保留原文件并暂停专用入口" };
    if (current.revision !== body.revision) return { status: 409, error: "配置已更新，请刷新后重新选择" };
    const model = body.undo === true ? current.previous : body.model;
    if (!valid(model) || (!modes.includes(model) && !isEligible(model))) {
      return { status: 400, error: "当前没有这个免费模型，请重新选择" };
    }
    if (model === current.model) return { status: 200, ...snapshot() };
    const next = { ...records, [current.id]: {
      model, previous: body.undo === true ? null : current.model, revision: current.revision + 1, updatedAt: new Date().toISOString(),
    }};
    try {
      mkdirSync(directory, { recursive: true });
      const tmp = file + "." + process.pid + ".tmp";
      writeFileSync(tmp, JSON.stringify({ schema: 1, clients: next }, null, 2), "utf8");
      renameSync(tmp, file);
      records = next;
    } catch { return { status: 500, error: "无法保存接入配置，仍使用原设置" }; }
    return { status: 200, ...snapshot() };
  }
  return { get, snapshot, change };
}
