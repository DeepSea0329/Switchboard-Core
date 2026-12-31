/**
 * Switchboard 协议适配层：Anthropic Messages ↔ OpenAI Chat Completions 纯函数转换。
 * 单独成模块是为了能脱离 HTTP/服务端副作用做单元测试（Source/scripts/protocol-test.mjs）。
 */
import { randomUUID } from "node:crypto";

/** Anthropic /v1/messages 请求体 → OpenAI chat 请求体 */
export function anthropicToChat(body) {
  const messages = [];
  if (body.system) {
    const sys = Array.isArray(body.system) ? body.system.map((b) => b.text ?? "").join("\n") : String(body.system);
    if (sys.trim()) messages.push({ role: "system", content: sys });
  }
  for (const m of body.messages ?? []) {
    const parts = Array.isArray(m.content) ? m.content : [{ type: "text", text: String(m.content ?? "") }];
    const texts = parts.filter((p) => p.type === "text").map((p) => p.text).join("");
    const toolUses = parts.filter((p) => p.type === "tool_use");
    const toolResults = parts.filter((p) => p.type === "tool_result");
    if (m.role === "assistant") {
      const msg = { role: "assistant", content: texts || null };
      if (toolUses.length) {
        msg.tool_calls = toolUses.map((t) => ({ id: t.id, type: "function", function: { name: t.name, arguments: JSON.stringify(t.input ?? {}) } }));
      }
      messages.push(msg);
    } else {
      for (const t of toolResults) {
        const content = Array.isArray(t.content) ? t.content.map((c) => c.text ?? "").join("") : (t.content ?? "");
        messages.push({ role: "tool", tool_call_id: t.tool_use_id, content: typeof content === "string" ? content : JSON.stringify(content) });
      }
      if (texts) messages.push({ role: "user", content: texts });
    }
  }
  const out = { messages };
  if (body.max_tokens) out.max_tokens = body.max_tokens;
  if (body.temperature != null) out.temperature = body.temperature;
  if (body.top_p != null) out.top_p = body.top_p;
  if (body.stop_sequences) out.stop = body.stop_sequences;
  if (body.stream) out.stream = true;
  if (Array.isArray(body.tools) && body.tools.length) {
    out.tools = body.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.input_schema } }));
  }
  if (body.tool_choice) {
    const tc = body.tool_choice;
    out.tool_choice = tc.type === "tool" ? { type: "function", function: { name: tc.name } } : tc.type === "any" ? "required" : tc.type === "none" ? "none" : "auto";
  }
  return out;
}

/** OpenAI chat 响应体 → Anthropic message 响应体 */
export function chatToAnthropic(json, model, echoModel) {
  const choice = json.choices?.[0] ?? {};
  const msg = choice.message ?? {};
  const content = [];
  if (msg.content) content.push({ type: "text", text: msg.content });
  for (const tc of msg.tool_calls ?? []) {
    let input = {};
    try { input = JSON.parse(tc.function?.arguments || "{}"); } catch {}
    content.push({ type: "tool_use", id: tc.id, name: tc.function?.name, input });
  }
  if (!content.length) content.push({ type: "text", text: "" });
  const stop = choice.finish_reason === "tool_calls" ? "tool_use" : choice.finish_reason === "length" ? "max_tokens" : "end_turn";
  return {
    id: json.id ?? "msg_" + randomUUID().slice(0, 12),
    type: "message", role: "assistant", model: echoModel ?? json.model ?? model, content, stop_reason: stop, stop_sequence: null,
    usage: { input_tokens: json.usage?.prompt_tokens ?? 0, output_tokens: json.usage?.completion_tokens ?? 0 },
  };
}
