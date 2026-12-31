// OpenAI Responses API (Codex) adapter: maps /v1/responses to the gateway's chat pipeline.
import { randomUUID } from "node:crypto";

export function toChat(body) {
  const messages = [];
  if (body.instructions) messages.push({ role: "system", content: String(body.instructions) });
  const input = body.input;
  const push = (it) => {
    if (!it) return;
    if (typeof it === "string") return messages.push({ role: "user", content: it });
    const role = it.role === "developer" ? "system" : it.role ?? "user";
    const c = it.content;
    if (it.type === "message" || it.role) {
      if (Array.isArray(c)) {
        const text = c.map((p) => p?.text ?? "").join("");
        const imgs = c.filter((p) => p?.type === "input_image" && (p?.image_url || p?.url));
        if (imgs.length) messages.push({ role, content: [{ type: "text", text }, ...imgs.map((p) => ({ type: "image_url", image_url: { url: p.image_url ?? p.url } }))] });
        else messages.push({ role, content: text });
      } else if (typeof c === "string") messages.push({ role, content: c });
      else if (c) messages.push({ role, content: c.output_text ?? c.text ?? "" });
    } else if (it.type === "function_call_output") {
      messages.push({ role: "tool", tool_call_id: it.call_id, content: String(it.output ?? "") });
    } else if (it.type === "function_call") {
      messages.push({ role: "assistant", tool_calls: [{ id: it.call_id, type: "function", function: { name: it.name, arguments: it.arguments ?? "{}" } }] });
    }
  };
  if (Array.isArray(input)) input.forEach(push); else if (input != null) push(input);
  const tools = (body.tools ?? []).filter((t) => t.type === "function").map((t) => ({ type: "function", function: t.function ?? { name: t.name, description: t.description ?? "", parameters: t.parameters ?? {} } }));
  const out = { model: String(body.model ?? "auto"), messages, tools: tools.length ? tools : undefined, temperature: typeof body.temperature === "number" ? body.temperature : undefined, max_tokens: body.max_output_tokens ?? undefined, stream: !!body.stream };
  if (body.tool_choice && body.tool_choice !== "auto") out.tool_choice = body.tool_choice?.type === "function" && body.tool_choice.name
    ? { type: "function", function: { name: body.tool_choice.name } } : body.tool_choice;
  if (body.text?.format?.type === "json_schema") out.response_format = { type: "json_schema", json_schema: { name: "r", schema: body.text.format.schema ?? {}, strict: true } };
  return out;
}

export function responseObject(json, model, body, items = null, status = "completed") {
  const id = `resp_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
  const msg = json?.choices?.[0]?.message ?? {};
  const text = msg.content ?? "";
  const reasoning = msg.reasoning_content ?? "";
  const list = [];
  for (const tc of msg.tool_calls ?? []) list.push({ type: "function_call", id: tc.id, call_id: tc.id, name: tc.function?.name, arguments: tc.function?.arguments ?? "", status: "completed" });
  if (reasoning) list.unshift({ type: "reasoning", id: "rsn_1", summary: [], content: [{ type: "reasoning_text", text: reasoning }] });
  if (text) list.push({ type: "message", id: "msg_1", role: "assistant", status: status === "completed" ? "completed" : "incomplete", content: [{ type: "output_text", text, annotations: [] }] });
  const output = (items ?? list).map((it) => (it.status ? it : { ...it, status: "completed" }));
  const usage = json?.usage;
  const created = Math.floor(Date.now() / 1000);
  return {
    id, object: "response", created_at: created, status, model,
    output,
    output_text: text,
    usage: usage ? { input_tokens: usage.prompt_tokens ?? 0, output_tokens: usage.completion_tokens ?? 0, total_tokens: usage.total_tokens ?? 0, input_tokens_details: { cached_tokens: usage.prompt_tokens_details?.cached_tokens ?? 0 }, output_tokens_details: { reasoning_tokens: usage.completion_tokens_details?.reasoning_tokens ?? 0 } } : null,
    parallel_tool_calls: true,
    tool_choice: body?.tool_choice ?? "auto",
    instructions: body?.instructions ?? null,
    tools: body?.tools ?? [],
    truncation: body?.truncation ?? "disabled",
    max_output_tokens: body?.max_output_tokens ?? null,
    user: body?.user ?? null,
    error: null, incomplete_details: status === "incomplete" ? { reason: "max_output_tokens" } : null, metadata: null, temperature: body?.temperature ?? null, top_p: body?.top_p ?? null,
  };
}

export function sseSend(res, type, obj) {
  res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...obj })}\n\n`);
}
