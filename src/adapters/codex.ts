import { firstLine } from '../recording.ts';
import type { RecordedSession, RecordedTurn } from '../recording.ts';
import type { Adapter, SourceFile } from './adapter.ts';
import { isObject, list, obj, parseJson, str, textOf, time, toolTurn, TurnList } from './shared.ts';
import type { Json } from './shared.ts';

const CONTEXT = /^\s*(<(environment_context|user_instructions|permissions|skills_instructions|turn_aborted|INSTRUCTIONS)|# AGENTS\.md instructions)/;
const FAILED = /\bexit(?:ed with)?[ _]code["\s:=]*-?[1-9]\d*\b|^Script failed|^collab \w+ failed|^live agent path .* not found/;

const SEALED = /gAAAAA[\w=.-]{40,}/g;
/** The provider encrypts messages between agents. Both ends keep the same sealed text, which makes it an id. */
const sealed = (text: string) => text.match(SEALED)?.[0];
const INNER_COMMAND = /exec_command\(\{[\s\S]*?cmd:\s*(["'`])((?:\\[\s\S]|(?!\1)[\s\S])*)\1/;

/** Only what Codex itself says counts, because the output of a command can quote any exit code. */
function failed(text: string): boolean {
  const [, head, body] = /^([\s\S]{0,400}?)^Output:\n([\s\S]*)$/m.exec(text) ?? [];
  if (head !== undefined) return head.split('\n').some(line => FAILED.test(line)) || (/^Script /.test(head) && failed(body!));
  const json = obj(parseJson(text)), code = json.exit_code ?? obj(json.metadata).exit_code;
  return typeof code === 'number' ? code !== 0 : FAILED.test(text.split('\n', 1)[0]!);
}

/** What Codex writes above the output of a command. */
const HEADER = /^(Chunk ID: .*\n)?Wall time: .*\n(Process .*\n)?(Original token count: .*\n)?Output:\n/;

/** Rollout files that Codex writes for GPT models, one per thread. */
export const codex: Adapter = {
  id: 'codex',
  reads: 'Codex sessions (~/.codex/sessions/**/rollout-*.jsonl) with their subagents',
  detect: file => file.records.slice(0, 5).some(r => isObject(r) && r.type === 'session_meta' && isObject(r.payload)),
  read,
};

function read(file: SourceFile): RecordedSession[] {
  const lines = file.records.filter(isObject);
  const meta = obj(lines.find(r => r.type === 'session_meta')?.payload);
  const id = str(meta.id) ?? file.path;
  const spawn = obj(obj(obj(meta.source).subagent).thread_spawn);
  const parent = str(meta.parent_thread_id) ?? str(spawn.parent_thread_id);
  const path = str(meta.agent_path) ?? str(spawn.agent_path) ?? '/root';
  const firstOwn = typeof meta.subagent_history_start_ordinal === 'number' ? meta.subagent_history_start_ordinal : 0;

  const turns = new TurnList();
  const started: NonNullable<RecordedSession['started']> = [];
  const threads = new Map<string, string>();
  if (parent) threads.set(path.split('/').slice(0, -1).join('/'), parent);
  let model: string | undefined;

  for (const line of lines) {
    if (typeof line.ordinal === 'number' && line.ordinal < firstOwn) continue;
    const p = obj(line.payload), at = time(line.timestamp);
    if (line.type === 'turn_context') model = str(p.model) ?? model;
    if (line.type === 'event_msg' && p.type === 'item_completed') activity(obj(p.item));
    if (line.type === 'response_item') item(p, at);
  }

  function activity(item: Json) {
    const thread = str(item.agent_thread_id);
    if (item.type !== 'SubAgentActivity' || !thread) return;
    const agentPath = str(item.agent_path);
    if (item.kind === 'interacted') for (const sent of turns.call(str(item.id))?.sent ?? []) sent.session = thread;
    if (item.kind !== 'started') return;
    if (agentPath) threads.set(agentPath, thread);
    started.push({ session: thread, call: str(item.id), name: agentPath?.split('/').at(-1)?.replace(/_/g, ' ') });
  }

  function item(p: Json, at: number | undefined) {
    const type = str(p.type) ?? '';
    if (type === 'reasoning') turns.think([textOf(p.summary), textOf(p.content)].filter(Boolean).join('\n\n'));
    else if (type === 'message') {
      const text = textOf(p.content);
      if (!text.trim()) return;
      if (p.role === 'assistant') turns.add({ kind: 'note', input: text, time: at });
      else if (p.role === 'user' && !CONTEXT.test(text)) turns.add({ kind: parent ? 'received' : 'prompt', input: text, time: at });
    } else if (type === 'agent_message') {
      const author = str(p.author) ?? '', text = textOf(p.content);
      const sender = threads.get(author);
      const body = text.includes('Payload:\n') ? text.slice(text.indexOf('Payload:\n') + 9) : text;
      const final = /Message Type: FINAL_ANSWER/.test(text);
      turns.add({ kind: 'received', title: `From ${author.split('/').at(-1)?.replace(/_/g, ' ') || 'another agent'}`, input: body, time: at, arrived: sealed(JSON.stringify(p.content)), ...(sender && final && { reports: [{ session: sender, text: body }] }) });
    } else if (type.endsWith('_call') && type !== 'agent_message') {
      const tool = str(p.name) ?? type.replace(/_call$/, '');
      const raw = p.arguments ?? p.input ?? p.action ?? p.query;
      const args = typeof raw === 'string' ? raw.replace(SEALED, '[encrypted by the provider]') : raw;
      const turn: RecordedTurn = toolTurn(tool, args, { call: str(p.call_id) ?? str(p.id), time: at });
      const command = tool === 'exec' && typeof args === 'string' ? INNER_COMMAND.exec(args)?.[2] : undefined;
      if (command) turn.title = firstLine(command.replace(/\\n/g, '\n').replace(/\\(["'`])/g, '$1'));
      if (tool === 'spawn_agent') turn.title = `spawn agent: ${str(obj(parseJson(String(args))).task_name)?.replace(/_/g, ' ') ?? 'unnamed'}`;
      if (tool === 'send_message' || tool === 'followup_task') {
        const { target, message } = obj(typeof raw === 'string' ? parseJson(raw) : raw), to = str(target) ?? '', text = str(message) ?? '', id = sealed(text);
        turn.sent = [{ session: threads.get(to) ?? threads.get(`${path}/${to}`), ...(id ? { id } : { text }) }];
      }
      if (sealed(JSON.stringify(raw ?? ''))) delete turn.tasks;
      turns.add(turn);
    } else if (type.endsWith('_output')) {
      const text = type === 'tool_search_output' ? list(p.tools).map(t => str(obj(t).name)).filter(Boolean).join('\n') : textOf(typeof p.output === 'string' || Array.isArray(p.output) ? p.output : obj(p.output).content);
      turns.result(str(p.call_id), text.replace(HEADER, ''), at, failed(text));
    }
  }

  const forked = str(meta.forked_from_id);
  return [{
    id,
    harness: 'codex',
    turns: turns.finish(),
    started,
    ...(model && { model }),
    ...(path !== '/root' && { name: path.split('/').at(-1)!.replace(/_/g, ' ') }),
    ...((str(meta.agent_role) ?? str(spawn.agent_role)) && { role: str(meta.agent_role) ?? str(spawn.agent_role) }),
    ...(parent && { parent: { session: parent } }),
    ...(forked && !parent && { fork: { session: forked } }),
  }];
}
