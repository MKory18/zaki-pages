// The chat's model, through any OpenAI-compatible endpoint (/chat/completions with tools, streamed).
// Plain fetch: no SDK. The key stays on the server.
import { config } from './config.ts';

export type LlmMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: LlmToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };
export interface LlmToolCall { id: string; type: 'function'; function: { name: string; arguments: string } }
export interface LlmTool { type: 'function'; function: { name: string; description: string; parameters: object } }
export interface LlmReply { content: string; toolCalls: LlmToolCall[]; finish: string }

export class LlmError extends Error {}

let model: { id: string; at: number } | null = null;
/** AI_MODEL if set; otherwise the first model the endpoint lists, read once an hour. */
export async function modelId(): Promise<string> {
  if (config.aiModel) return config.aiModel;
  if (model && Date.now() - model.at < 3600_000) return model.id;
  const r = await fetch(`${config.aiBase}/models`, { headers: { authorization: `Bearer ${config.aiKey}` }, signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new LlmError(`models ${r.status}`);
  const j = await r.json() as { data?: { id: string }[] };
  const id = j.data?.[0]?.id;
  if (!id) throw new LlmError('no model listed; set AI_MODEL');
  model = { id, at: Date.now() };
  return id;
}

/** Hides <think>…</think> as it streams, for servers that put reasoning inside the text. */
function thinkFilter() {
  let inside = false, pending = '';
  return (chunk: string): string => {
    pending += chunk;
    let out = '';
    for (;;) {
      if (inside) {
        const end = pending.indexOf('</think>');
        if (end < 0) { pending = pending.slice(-8); return out; }
        pending = pending.slice(end + 8); inside = false;
      } else {
        const start = pending.indexOf('<think>');
        if (start < 0) {
          // Hold back a possible half tag at the end.
          const keep = Math.max(pending.lastIndexOf('<'), -1);
          const safe = keep >= 0 && '<think>'.startsWith(pending.slice(keep)) ? keep : pending.length;
          out += pending.slice(0, safe); pending = pending.slice(safe);
          return out;
        }
        out += pending.slice(0, start); pending = pending.slice(start + 7); inside = true;
      }
    }
  };
}

/** One streamed completion. Text goes to onText as it arrives; tool calls come back whole. */
export async function complete(messages: LlmMessage[], tools: LlmTool[], onText: (t: string) => void, opts: { maxTokens?: number; temperature?: number; timeoutMs?: number } = {}): Promise<LlmReply> {
  // No tools, no tool_choice: some OpenAI-compatible servers refuse a tool_choice with an empty list.
  const body = JSON.stringify({ model: await modelId(), messages, ...(tools.length ? { tools, tool_choice: 'auto' } : {}), stream: true, temperature: opts.temperature ?? 0.4, max_tokens: opts.maxTokens ?? 2000 });
  let res: Response | null = null;
  for (let attempt = 0; attempt < 2 && !res; attempt++) {
    try {
      const r = await fetch(`${config.aiBase}/chat/completions`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${config.aiKey}`, accept: 'text/event-stream' }, body, signal: AbortSignal.timeout(opts.timeoutMs ?? 90_000),
      });
      if (r.ok && r.body) res = r;
      else if (r.status < 500 && r.status !== 429) throw new LlmError(`model refused ${r.status}: ${(await r.text()).slice(0, 200)}`);
    } catch (e) { if (e instanceof LlmError || attempt === 1) throw e; }
    if (!res && attempt === 0) await new Promise((ok) => setTimeout(ok, 800));
  }
  if (!res?.body) throw new LlmError('model unreachable');

  const filter = thinkFilter();
  let content = '', finish = '';
  const calls: LlmToolCall[] = [];
  const reader = res.body.getReader(), dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true }).replace(/\r/g, '');
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') continue;
      let j: any; try { j = JSON.parse(data); } catch { continue; }
      const ch = j.choices?.[0];
      if (!ch) continue;
      const d = ch.delta ?? {};
      if (typeof d.content === 'string' && d.content) {
        const shown = filter(d.content);
        if (shown) { content += shown; onText(shown); }
      }
      for (const t of d.tool_calls ?? []) {
        const k = typeof t.index === 'number' ? t.index : calls.length;
        calls[k] ??= { id: t.id ?? `call_${k}`, type: 'function', function: { name: '', arguments: '' } };
        if (t.id) calls[k].id = t.id;
        if (t.function?.name) calls[k].function.name += t.function.name;
        if (t.function?.arguments) calls[k].function.arguments += t.function.arguments;
      }
      if (ch.finish_reason) finish = ch.finish_reason;
    }
  }
  return { content: content.trim(), toolCalls: calls.filter((c) => c?.function.name), finish };
}
