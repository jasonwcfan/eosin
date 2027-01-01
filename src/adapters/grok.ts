import type { RecordedSession } from '../recording.ts';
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
  const raw = obj(u.rawOutput), answer = Object.entries(obj(raw.output))[0];
  const value = answer?.[1] ?? raw.output;
  const text = contentText(u.content) || (typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value));
  const exit = raw.exit_code ?? raw.exitCode;
  return { text, failed: u.status === 'failed' || /err/i.test(answer?.[0] ?? '') || (typeof exit === 'number' && exit !== 0) };
}

function read(file: SourceFile): RecordedSession[] {
  const summary = obj(file.sibling('summary.json'));
  const lines = file.records.filter(isObject);
  const id = lines.map(r => str(obj(r.params).sessionId)).find(Boolean) ?? file.path;
  const child = summary.session_kind === 'subagent';
  const turns = new TurnList();
  const started: NonNullable<RecordedSession['started']> = [];
  const spawning: { call: string; description?: string }[] = [];
  let model: string | undefined;
  let open: { type: string; text: string; at?: number } | undefined;

  const close = () => {
    if (open?.text.trim()) {
      if (open.type === 'agent_thought_chunk') turns.think(open.text);
      else turns.add({ kind: open.type === 'agent_message_chunk' ? 'note' : child ? 'received' : 'prompt', input: open.text, time: open.at });
    }
    open = undefined;
  };

  for (const line of lines) {
    const u = updateOf(line), type = str(u.sessionUpdate) ?? '';
    const at = time(typeof line.timestamp_us === 'number' ? line.timestamp_us / 1000 : line.timestamp);
    if (type.endsWith('_chunk')) {
      model = str(obj(u._meta).modelId) ?? model;
      if (open?.type !== type) close();
      open ??= { type, text: '', at };
      open.text += textOf(u.content);
      continue;
    }
    close();
    if (type === 'tool_call') call(u, at);
    else if (type === 'tool_call_update') {
      if (u.status === 'completed' || u.status === 'failed') {
        const { text, failed } = resultOf(u);
        turns.result(str(u.toolCallId), text, at, failed);
      }
      const done = obj(u.rawOutput), turn = turns.call(str(u.toolCallId));
      if (turn && done.type === 'SubagentCompleted' && str(done.subagent_id)) turn.resultOf = [str(done.subagent_id)!];
    } else if (type === 'subagent_spawned') {
      const k = Math.max(0, spawning.findIndex(s => s.description === u.description));
      const [from] = spawning.splice(k, 1);
      const session = str(u.child_session_id);
      if (session) started.push({ session, call: from?.call, name: str(u.description), role: str(u.subagent_type) });
    }
  }
  close();

  function call(u: Json, at: number | undefined) {
    const input = obj(u.rawInput), id = str(u.toolCallId);
    const wrapped = str(input.tool_name);
    const tool = str(obj(obj(u._meta)['x.ai/tool']).name) ?? str(u.title) ?? 'tool';
    const turn = tool === 'use_tool' && wrapped ? toolTurn(wrapped, input.tool_input ?? input.arguments, { call: id, time: at }) : toolTurn(tool, input, { call: id, time: at });
    if (tool === 'send_message' && str(input.subagent_id)) turn.sentTo = [str(input.subagent_id)!];
    if (tool === 'spawn_subagent' && id) spawning.push({ call: id, description: str(input.description) });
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
