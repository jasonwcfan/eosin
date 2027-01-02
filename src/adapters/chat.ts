import type { RecordedSession, RecordedTurn } from '../recording.ts';
import type { Adapter } from './adapter.ts';
import { isObject, list, obj, parseJson, str, textOf, time, toolTurn, TurnList } from './shared.ts';
import type { Json } from './shared.ts';

const TAGGED = /<(think|tool_call|tool_response)>\s*([\s\S]*?)\s*<\/\1>/g;

/** What a tool adds to plain chat messages. */
export interface ChatHooks {
  received?(turn: RecordedTurn, message: Json): void;
  called?(turn: RecordedTurn, args: Json): void;
}

/** Reads a list of chat messages as OpenAI, Anthropic and ShareGPT write them. Most servers for open-weight models use the first. */
export function chatTurns(messages: unknown[], startedByAgent: boolean, hooks: ChatHooks = {}): RecordedTurn[] {
  const turns = new TurnList();
  let untracked: RecordedTurn[] = [];
  const answer = (id: string | undefined, text: string, at?: number, failed?: boolean) => {
    const known = turns.call(id);
    const turn = known ?? untracked[0];
    if (!turn) return;
    untracked = untracked.filter(t => t !== turn);
    turn.output = text;
    if (at !== undefined) turn.end = at;
    if (failed) turn.failed = true;
  };
  const call = (tool: string, args: unknown, id: string | undefined, at?: number) => {
    const turn = turns.add(toolTurn(tool, args, { call: id, time: at }));
    untracked.push(turn);
    hooks.called?.(turn, obj(typeof args === 'string' ? parseJson(args) : args));
  };
  const note = (text: string, at?: number, end?: number) => text.trim() && turns.add({ kind: 'note', input: text.trim(), time: at, end });

  for (const item of messages) {
    const m = obj(item);
    const at = time(m.timestamp ?? m.created_at);
    const end = at !== undefined && typeof m.durationMs === 'number' ? at + m.durationMs : undefined;
    const role = str(m.role) ?? ({ human: 'user', gpt: 'assistant', system: 'system', tool: 'tool' } as Record<string, string>)[str(m.from) ?? ''];
    const content = m.content ?? m.value;
    if (role === 'user') {
      for (const b of list(content)) if (obj(b).type === 'tool_result') answer(str(obj(b).tool_use_id), textOf(obj(b).content), at, obj(b).is_error === true);
      const text = textOf(Array.isArray(content) ? content.filter(b => obj(b).type !== 'tool_result') : content);
      if (text.trim()) {
        const turn = turns.add({ kind: startedByAgent ? 'received' : 'prompt', input: text, time: at });
        hooks.received?.(turn, m);
      }
    } else if (role === 'assistant') {
      turns.think(str(m.reasoning) ?? str(m.reasoning_content) ?? str(m.reasoningContent) ?? textOf(obj(m.reasoning).content));
      if (typeof content === 'string') {
        for (const [, tag, body] of content.matchAll(TAGGED)) if (tag === 'think') turns.think(body);
        note(content.replace(TAGGED, ''), at, end);
        for (const [, tag, body] of content.matchAll(TAGGED)) {
          const c = tag === 'tool_call' ? obj(parseJson(body!)) : undefined;
          if (c?.name) call(String(c.name), c.arguments, undefined, at);
        }
      }
      for (const b of list(content)) {
        const block = obj(b);
        if (block.type === 'thinking' || block.type === 'reasoning') turns.think(str(block.thinking) ?? str(block.text));
        else if (block.type === 'tool_use' || block.type === 'toolCall') call(str(block.name) ?? 'tool', block.input ?? block.arguments, str(block.id), at);
        else note(textOf([block]), at, end);
      }
      const calls = typeof m.tool_calls === 'string' ? parseJson(m.tool_calls) : m.tool_calls ?? m.toolCalls ?? m.function_call;
      for (const t of isObject(calls) ? [calls] : list(calls)) {
        const c = obj(t), f = isObject(c.function) ? c.function : c;
        call(str(f.name) ?? 'tool', f.arguments, str(c.id) ?? str(c.call_id), at);
      }
    } else if (role === 'tool' || role === 'toolResult' || role === 'function') {
      const text = textOf(content);
      const tagged = (str(m.tool_call_id) ?? str(m.toolCallId)) === undefined ? [...text.matchAll(TAGGED)].filter(([, tag]) => tag === 'tool_response') : [];
      for (const [, , body] of tagged) {
        const r = obj(parseJson(body!));
        answer(str(r.tool_call_id) || undefined, r.content === undefined ? body! : typeof r.content === 'string' ? r.content : JSON.stringify(r.content), at);
      }
      if (!tagged.length) answer(str(m.tool_call_id) ?? str(m.toolCallId), text, at, m.isError === true || m.is_error === true);
    }
  }
  return turns.finish();
}

const messagesOf = (r: unknown) => [obj(r).messages, obj(r).conversations, obj(obj(r).request).messages].find(Array.isArray) as unknown[] | undefined;
const isMessage = (r: unknown) => isObject(r) && typeof r.role === 'string' && (r.content !== undefined || r.tool_calls !== undefined);
const isEnvelope = (r: unknown) => isObject(r) && r.type === 'message' && isMessage(r.message);

/** Plain chat logs: what vLLM, SGLang, Ollama, OpenRouter and most home-made agent loops for open-weight models produce. */
export const chat: Adapter = {
  id: 'chat',
  reads: 'Chat messages in the OpenAI, Anthropic or ShareGPT form, one conversation per file or per line, and Hugging Face session traces',
  detect: file => file.records.some(r => messagesOf(r) || isMessage(r) || isEnvelope(r)) || (Array.isArray(file.records[0]) && file.records[0].some(isMessage)),
  read(file) {
    const base = file.path.split(/[\\/]/).at(-1)!.replace(/\.jsonl?$/, '');
    const whole = file.records.flatMap(r => (Array.isArray(r) ? [{ messages: r }] : messagesOf(r) ? [r as Json] : []));
    if (whole.length) return whole.map((r, i) => conversation(r, messagesOf(r)!, whole.length > 1 ? `${base} ${i + 1}` : base));
    const head = file.records.filter(isObject).find(r => r.type === 'session') ?? {};
    return [conversation(head, file.records.flatMap(r => (isEnvelope(r) ? [obj(r).message] : isMessage(r) ? [r] : [])), base)];
  },
};

function conversation(r: Json, messages: unknown[], fallback: string): RecordedSession {
  const parent = str(r.parent_session_id) ?? str(r.parent_id);
  const model = str(r.model) ?? messages.map(m => str(obj(m).model)).find(Boolean);
  const name = str(r.name) ?? str(r.title);
  return {
    id: str(r.id) ?? str(r.session_id) ?? fallback,
    harness: str(r.harness) ?? 'chat',
    name: name ?? fallback,
    turns: chatTurns(messages, !!parent),
    ...(str(r.role) && { role: str(r.role) }),
    ...(model && { model }),
    ...(parent && { parent: { session: parent, ...(str(r.parent_call_id) && { call: str(r.parent_call_id) }) } }),
  };
}

