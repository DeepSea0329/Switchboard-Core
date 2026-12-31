import { randomUUID } from "node:crypto";
import { responseObject } from "./responses.mjs";

export function normalizeUsage(usage, payload, text) {
  const valid = v => Number.isSafeInteger(v) && v >= 0;
  const input = usage?.prompt_tokens ?? usage?.input_tokens;
  const output = usage?.completion_tokens ?? usage?.output_tokens;
  const total = usage?.total_tokens;
  const actual = valid(total) && total > 0 ? total :
    (valid(input) && valid(output) && input + output > 0 ? input + output : null);
  const promptEstimate = () => Math.max(1, Math.ceil(JSON.stringify([payload.messages, payload.tools]).length / 3.5));
  if (actual != null) {
    // 上游只报总数时，只估算分配比例。两项相加始终等于上游总数。
    const knownInput = valid(input) && input <= actual, knownOutput = valid(output) && output <= actual;
    const prompt = knownInput ? input : knownOutput ? actual - output : Math.min(actual, promptEstimate());
    const uncertain = (!knownInput && !knownOutput) || (valid(input) && valid(output) && input + output !== actual);
    return { ...usage, prompt_tokens: prompt, completion_tokens: actual - prompt, total_tokens: actual,
      estimated: usage?.estimated === true, split_estimated: uncertain || usage?.split_estimated === true };
  }
  const prompt = valid(input) && input > 0 ? input : promptEstimate();
  const completion = valid(output) && output > 0 ? output : Math.max(1, Math.ceil(text.length / 3.5));
  return { ...usage, prompt_tokens: prompt, completion_tokens: completion,
    total_tokens: prompt + completion, estimated: true, split_estimated: true };
}

export function hasAnswer(message) {
  return Boolean(message?.content?.trim?.() || message?.tool_calls?.some(t => t.function?.name));
}

// 逐行解码，兼容切在 UTF-8 字符中间的分片、CRLF、心跳以及没有尾换行的 [DONE]。
async function* frames(body) {
  let buffer = "";
  const decoder = new TextDecoder();
  function* lines() {
    let split;
    while ((split = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, split).trim();
      buffer = buffer.slice(split + 1);
      if (line.startsWith("data:") && line.slice(5).trim()) yield line.slice(5).trim();
    }
    if (buffer.length > 4 * 1024 * 1024) throw Error("上游流式帧过大");
  }
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    yield* lines();
  }
  buffer += decoder.decode() + "\n";
  yield* lines();
}

function responseStream(write, model, body) {
  let seq = 0;
  const send = (type, data) => write("event: " + type + "\ndata: " + JSON.stringify({ type, sequence_number: seq++, ...data }) + "\n\n");
  const base = responseObject({}, model, body, [], "in_progress");
  const items = [], calls = new Map();
  let msgIndex = -1, text = "";
  function add(item) {
    const index = items.push(item) - 1;
    send("response.output_item.added", { output_index: index, item });
    return index;
  }
  function part(idx) { return { output_index: idx, item_id: items[idx].id, content_index: 0 }; }
  return {
    start() {
      send("response.created", { response: base });
      send("response.in_progress", { response: base });
    },
    delta(d) {
      if (d.content) {
        if (msgIndex < 0) {
          msgIndex = add({ type: "message", id: "msg_" + randomUUID(), role: "assistant", status: "in_progress", content: [] });
          send("response.content_part.added", { ...part(msgIndex), part: { type: "output_text", text: "", annotations: [] } });
        }
        text += d.content;
        send("response.output_text.delta", { ...part(msgIndex), delta: d.content });
      }
      for (const call of d.tool_calls ?? []) {
        const key = call.index ?? 0;
        if (!calls.has(key)) calls.set(key, add({ type: "function_call", id: "fc_" + randomUUID(),
          call_id: call.id || "call_" + randomUUID(), status: "in_progress", name: call.function?.name ?? "", arguments: "" }));
        const idx = calls.get(key), item = items[idx];
        if (call.id) item.call_id = call.id;
        if (call.function?.name) item.name = call.function.name;
        if (call.function?.arguments) {
          item.arguments += call.function.arguments;
          send("response.function_call_arguments.delta", { output_index: idx, item_id: item.id, delta: call.function.arguments });
        }
      }
    },
    end(usage, finish) {
      const status = finish === "length" ? "incomplete" : "completed";
      for (const [idx, item] of items.entries()) {
        item.status = status;
        if (item.type === "message") {
          item.content = [{ type: "output_text", text, annotations: [] }];
          send("response.output_text.done", { ...part(idx), text });
          send("response.content_part.done", { ...part(idx), part: item.content[0] });
        } else {
          send("response.function_call_arguments.done", { output_index: idx, item_id: item.id, name: item.name, arguments: item.arguments });
        }
        send("response.output_item.done", { output_index: idx, item });
      }
      const response = responseObject({ usage }, model, body, items, status);
      Object.assign(response, { id: base.id, created_at: base.created_at, output_text: text });
      send("response." + status, { response });
    },
    fail(message) { send("response.failed", { response: { ...base, status: "failed", error: { code: "server_error", message } } }); }
  };
}

function anthropicStream(write, model, payload) {
  const send = (type, data) => write("event: " + type + "\ndata: " + JSON.stringify({ type, ...data }) + "\n\n");
  let index = 0, open = null;
  const close = () => {
    if (open) send("content_block_stop", { index: index++ });
    open = null;
  };
  function fragment(type, field, value) {
    if (open !== type) {
      close();
      open = type;
      send("content_block_start", { index, content_block: { type, [field]: "" } });
    }
    send("content_block_delta", { index, delta: { type: type + "_delta", [field]: value } });
  }
  return {
    start() {
      send("message_start", { message: { id: "msg_" + randomUUID(), type: "message", role: "assistant", model, content: [],
        stop_reason: null, stop_sequence: null, usage: { input_tokens: Math.ceil(JSON.stringify(payload.messages).length / 4), output_tokens: 0 } } });
    },
    delta(d) {
      if (d.reasoning_content) fragment("thinking", "thinking", d.reasoning_content);
      if (d.content) fragment("text", "text", d.content);
    },
    end(usage, finish, tools) {
      close();
      for (const call of tools.values()) {
        send("content_block_start", { index, content_block: { type: "tool_use", id: call.id, name: call.name, input: {} } });
        send("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: call.args || "{}" } });
        send("content_block_stop", { index: index++ });
      }
      send("message_delta", { delta: { stop_reason: tools.size ? "tool_use" : finish === "length" ? "max_tokens" : "end_turn", stop_sequence: null },
        usage: { input_tokens: usage.prompt_tokens, output_tokens: usage.completion_tokens } });
      send("message_stop", {});
    },
    fail(message) { send("error", { error: { type: "api_error", message } }); }
  };
}

// 只在有可见回答或工具调用后承诺 HTTP 200。已开始转发后永不换模型。
export async function relay({ body, payload, meta, write, start, state }) {
  const adapter = meta.protocol === "responses" ? responseStream(write, meta.echoModel, meta.responseBody)
    : meta.protocol === "messages" ? anthropicStream(write, meta.echoModel, payload) : null;
  const tools = new Map();
  let pending = [], done = false, finish = null, visible = false, text = "", reported = null;
  const forward = frame => adapter ? adapter.delta(frame.choices?.[0]?.delta ?? {}) : write("data: " + JSON.stringify(frame) + "\n\n");
  state.fail = message => adapter ? adapter.fail(message) : write("data: " + JSON.stringify({ error: { code: "upstream_stream_interrupted", message } }) + "\n\n");
  for await (const raw of frames(body)) {
    if (raw === "[DONE]") { done = true; break; }
    let frame;
    try { frame = JSON.parse(raw); } catch { throw Error("上游 SSE 数据无效"); }
    if (frame.error) throw Error("上游流式错误 " + String(frame.error.code ?? frame.error.type ?? "").slice(0, 60));
    if (frame.model) state.model = frame.model;
    if (frame.id) state.id = frame.id;
    const choice = frame.choices?.[0], delta = choice?.delta ?? {};
    if (choice?.finish_reason) finish = choice.finish_reason;
    text += (delta.content ?? "") + (delta.reasoning_content ?? "");
    if (delta.content?.trim()) visible = true;
    for (const call of delta.tool_calls ?? []) {
      const i = call.index ?? 0;
      const t = tools.get(i) ?? { args: "" };
      if (call.id) t.id = call.id;
      if (call.function?.name) t.name = call.function.name;
      if (call.function?.arguments) { t.args += call.function.arguments; text += call.function.arguments; }
      tools.set(i, t);
      if (t.name) visible = true;
    }
    if (frame.usage) {
      reported = frame.usage;
      frame.usage = normalizeUsage(reported, payload, text);
    }
    if (!visible) {
      if (pending.length >= 8192 || text.length > 512000) throw Error("上游未返回可见内容");
      pending.push(frame);
      continue;
    }
    if (pending) {
      start();
      adapter?.start();
      for (const saved of pending) forward(saved);
      pending = null;
    }
    forward(frame);
  }
  if (!visible) throw Error("上游返回空答案" + (finish === "length" ? "，输出上限已用完" : ""));
  if ((!done && !finish) || finish === "error") throw Error("上游流提前结束");
  const usage = normalizeUsage(reported, payload, text);
  if (adapter) adapter.end(usage, finish, tools);
  else {
    if (!reported && meta.includeUsage) {
      const receipt = { id: state.id || "chatcmpl-" + meta.decisionId, object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000), model: state.model || meta.echoModel, choices: [], usage };
      write("data: " + JSON.stringify(receipt) + "\n\n");
    }
    write("data: [DONE]\n\n");
  }
  return usage;
}
