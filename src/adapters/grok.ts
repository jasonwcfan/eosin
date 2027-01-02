import type { RecordedSession, RecordedTurn } from '../recording.ts';
import type { Adapter, SourceFile } from './adapter.ts';
import { isObject, list, obj, str, textOf, time, toolTurn, TurnList } from './shared.ts';
import type { Json } from './shared.ts';

const updateOf = (r: unknown) => obj(obj(obj(r).params).update);

/** Session folders of Grok Build. Its `updates.jsonl` holds the whole conversation as a stream of updates. */
export const grok: Adapter = {
  id: 'grok',
  reads: 'Grok Build sessions (~/.grok/sessions/*/*/updates.jsonl) with their subagents',
  ignores: /[\\/](chat_history|events|rewind_points|prompt_history|feedback)\.jsonl$|[\\/](summary|signals|usage|plan|plan_mode|prompt_context|tool_definitions|resources_state|announcement_state|goal)\.json$|[\\/]compaction_checkpoints[\\/]|[\\/]subagents[\\/][^\\/]+[\\/](meta|output)\.json$/,
  detect: file => file.records.slice(0, 5).some(r => isObject(r) && /session\/update$/.test(str(r.method) ?? '') && typeof updateOf(r).sessionUpdate === 'string'),
  read,
};

/** What Grok Build adds below the words of a subagent. */
const META = /\s*<subagent_meta>[\s\S]*$/;

/** An agent that finished in the background reports below the result of whatever call ends next. */
const REMINDER = /<system-reminder>\nBackground subagent "([^"\n]+)"[^\n]* completed successfully\.\n[\s\S]*?\n=== Output ===\n([\s\S]*?)\s*<subagent_meta>id=\1,[\s\S]*?<\/system-reminder>/g;

const contentText = (content: unknown) =>
  list(content)
    .map(c => {
      const block = obj(c);
      return block.type === 'diff' ? `${str(block.path)}\n${str(block.newText) ?? ''}` : textOf(block.content ?? block.text);
    })
    .filter(Boolean)
    .join('\n');

/** Tools of MCP servers answer in `rawOutput` instead of `content`. */
function resultOf(u: Json): { text: string; failed: boolean } {
  const raw = obj(u.rawOutput), answer = Object.entries(obj(raw.output)).find(([, v]) => v !== null);
  const bytes = list(raw.output).every(n => typeof n === 'number') ? list(raw.output) as number[] : [];
  const value = answer?.[1] ?? (bytes.length ? new TextDecoder().decode(Uint8Array.from(bytes)) : raw.output);
  const text = contentText(u.content) || (typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value));
  const exit = raw.exit_code ?? raw.exitCode;
  return { text, failed: u.status === 'failed' || /^err(or)?$/i.test(answer?.[0] ?? '') || (typeof exit === 'number' && exit !== 0) };
}

function read(file: SourceFile): RecordedSession[] {
  const summary = obj(file.sibling('summary.json'));
  const lines = file.records.filter(isObject);
  const id = lines.map(r => str(obj(r.params).sessionId)).find(Boolean) ?? file.path;
  const child = summary.session_kind === 'subagent';
  /** The results as the model read them. The updates leave some of them out, and every reminder. */
  const read = new Map(list(file.sibling('chat_history.jsonl')).map(obj).flatMap(m => (m.type === 'tool_result' && str(m.tool_call_id) && str(m.content) ? [[str(m.tool_call_id), str(m.content)!] as const] : [])));
  const turns = new TurnList();
  const started: NonNullable<RecordedSession['started']> = [];
  /** The message that began the current round of the conversation. */
  let opened: RecordedTurn | undefined;
  let model: string | undefined;
  let open: { type: string; text: string; at?: number } | undefined;

  const close = () => {
    if (open?.text.trim()) {
      if (open.type === 'agent_thought_chunk') turns.think(open.text);
      else {
        const said = open.type === 'agent_message_chunk';
        const turn = turns.add({ kind: said ? 'note' : child ? 'received' : 'prompt', input: open.text, time: open.at });
        if (!said) opened ??= turn;
      }
    }
    open = undefined;
  };

  for (const line of lines) {
    const u = updateOf(line), type = str(u.sessionUpdate) ?? '';
    const at = time(typeof line.timestamp_us === 'number' ? line.timestamp_us / 1000 : line.timestamp);
    if (type.endsWith('_chunk')) {
      model = str(obj(u._meta).modelId) ?? model;
      // Only the prompt that starts a round has an index. Each message that arrives during one is a chunk of its own.
      if (open?.type !== type || (type === 'user_message_chunk' && obj(u._meta).promptIndex === undefined)) close();
      open ??= { type, text: '', at };
      open.text += textOf(u.content);
      continue;
    }
    close();
    if (type === 'tool_call') call(u, at);
    else if (type === 'tool_call_update') {
      if (u.status === 'completed' || u.status === 'failed') {
        const { text, failed } = resultOf(u), whole = read.get(str(u.toolCallId)) ?? '';
        turns.result(str(u.toolCallId), !text.trim() || whole.startsWith(text) ? whole || text : text, at, failed);
        answered(u, text);
        const turn = turns.call(str(u.toolCallId)), late = [...whole.matchAll(REMINDER)].map(([, session, said]) => ({ session, text: said }));
        if (turn && late.length) turn.reports = [...(turn.reports ?? []), ...late];
      }
    } else if (type === 'subagent_spawned') {
      const known = startOf(str(u.child_session_id));
      if (known) Object.assign(known, { name: str(u.description), role: str(u.subagent_type) });
    } else if (type === 'turn_completed') {
      if (opened) opened.arrived = str(u.prompt_id);
      opened = undefined;
    }
  }
  close();

  function startOf(session: string | undefined) {
    if (!session) return undefined;
    const known = started.find(s => s.session === session) ?? { session };
    if (!started.includes(known)) started.push(known);
    return known;
  }

  /** Answers name the agents they are about. */
  function answered(u: Json, text: string) {
    const turn = turns.call(str(u.toolCallId)), raw = obj(u.rawOutput);
    if (!turn) return;
    if (turn.tool === 'spawn_subagent' && !turn.sent) {
      const known = startOf(str(raw.subagent_id) ?? /^subagent_id: (\S+)$/m.exec(text)?.[1]);
      if (known) known.call ??= turn.call;
    }
    if (turn.sent && raw.outcome === 'accepted') turn.sent[0]!.id = str(raw.message_id);
    if (turn.sent && typeof raw.outcome === 'string' && raw.outcome !== 'accepted') turn.failed = true;
    if (raw.type === 'SubagentCompleted' && str(raw.subagent_id)) turn.reports = [{ session: str(raw.subagent_id), text: str(raw.output) ?? '' }];
    const results = raw.type === 'TaskOutput' ? [...list(obj(raw.MultiResult).results), raw.Result, raw.SingleResult, raw].map(obj) : [];
    const reports = results.flatMap(r => (str(r.task_id) && r.status === 'completed' ? [{ session: str(r.task_id), text: (str(r.output) ?? '').replace(META, '') }] : []));
    if (reports.length) turn.reports = reports;
  }

  function call(u: Json, at: number | undefined) {
    const input = obj(u.rawInput), id = str(u.toolCallId);
    const wrapped = str(input.tool_name);
    const tool = str(obj(obj(u._meta)['x.ai/tool']).name) ?? str(u.title) ?? 'tool';
    const turn = tool === 'use_tool' && wrapped ? toolTurn(wrapped, input.tool_input ?? input.arguments, { call: id, time: at }) : toolTurn(tool, input, { call: id, time: at });
    if (/^send_(subagent_)?message$/.test(tool)) turn.sent = [{ session: str(input.subagent_id), text: str(input.text) ?? str(input.message) }];
    if (tool === 'spawn_subagent' && str(input.resume_from)) turn.sent = [{ session: str(input.resume_from), text: str(input.prompt) }];
    turns.add(turn);
  }

  const parent = str(summary.parent_session_id);
  return [{
    id,
    harness: 'grok-build',
    turns: turns.finish(),
    started,
    ...((model ?? str(summary.current_model_id)) && { model: model ?? str(summary.current_model_id) }),
    ...(str(summary.generated_title) && { name: str(summary.generated_title) }),
    ...(child && str(summary.agent_name) && { role: str(summary.agent_name) }),
    ...(parent && !child && { fork: { session: parent } }),
  }];
}
